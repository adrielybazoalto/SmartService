import { z } from 'zod'
import type { Db } from '@/lib/supabase/types'
import { registrarEvento } from '@/backend/bitacora'
import { ControlKardex } from '@/backend/inventario'
import { ErrorCompras, traducirErrorBDCompras } from './errores'
import { comoDbCU15 } from './tipos-bd'

/**
 * CU21 — Registrar Devoluciones de Productos a Proveedores (extiende CU15).
 *
 * Sin cambios en la BD: la salida se registra como ajuste negativo mediante
 * ControlKardex.registrarAjuste (fn_registrar_ajuste, transaccional). El
 * stock contado enviado es el stock actual menos lo devuelto.
 */

/** Acción de bitácora propia de la devolución. */
export const ACCION_BITACORA_DEVOLUCION = 'REGISTRAR_DEVOLUCION_PROVEEDOR'

export const registrarDevolucionSchema = z.strictObject({
  proveedor_id: z
    .number({ message: 'Seleccione el proveedor' })
    .int()
    .positive('Seleccione el proveedor'),
  producto_id: z
    .number({ message: 'Seleccione el producto' })
    .int()
    .positive('Seleccione el producto'),
  cantidad: z
    .number({ message: 'La cantidad es obligatoria' })
    .positive('La cantidad debe ser mayor a 0')
    .refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6, 'La cantidad admite máximo 2 decimales'),
  motivo: z
    .string({ message: 'El motivo es obligatorio' })
    .trim()
    .min(5, 'El motivo es obligatorio (mínimo 5 caracteres)')
    .max(300, 'El motivo no puede superar 300 caracteres'),
})

export type RegistrarDevolucionInput = z.input<typeof registrarDevolucionSchema>

export interface ResultadoDevolucionDTO {
  movimientoId: number
  producto: string
  cantidad: number
  stockAnterior: number
  stockResultante: number
}

export class ControlDevolucionProveedor {
  static async registrar(
    db: Db,
    usuarioId: number,
    input: RegistrarDevolucionInput,
    ip: string | null = null,
  ): Promise<ResultadoDevolucionDTO> {
    const datos = registrarDevolucionSchema.parse(input)
    const dbCU15 = comoDbCU15(db)

    const { data: vinculo, error: errorVinculo } = await dbCU15
      .from('producto_proveedor')
      .select('id')
      .eq('producto_id', datos.producto_id)
      .eq('proveedor_id', datos.proveedor_id)
      .maybeSingle()
    if (errorVinculo) throw traducirErrorBDCompras(errorVinculo, 'No se pudo verificar el proveedor del producto')
    if (!vinculo) throw new ErrorCompras('El producto no está asociado a ese proveedor')

    const { data: proveedor, error: errorProveedor } = await dbCU15
      .from('proveedor')
      .select('razon_social')
      .eq('id', datos.proveedor_id)
      .maybeSingle()
    if (errorProveedor) throw traducirErrorBDCompras(errorProveedor, 'No se pudo leer el proveedor')
    if (!proveedor) throw new ErrorCompras('El proveedor no existe')

    const { data: producto, error: errorProducto } = await dbCU15
      .from('producto')
      .select('nombre, stock_disponible')
      .eq('id', datos.producto_id)
      .maybeSingle()
    if (errorProducto) throw traducirErrorBDCompras(errorProducto, 'No se pudo leer el producto')
    if (!producto) throw new ErrorCompras('El producto no existe')

    const stockLeido = Number(producto.stock_disponible)
    if (datos.cantidad > stockLeido) {
      throw new ErrorCompras(`Stock insuficiente: disponible ${stockLeido}, a devolver ${datos.cantidad}`)
    }

    const ajuste = await ControlKardex.registrarAjuste(
      db,
      usuarioId,
      {
        producto_id: datos.producto_id,
        stock_contado: Math.round((stockLeido - datos.cantidad) * 100) / 100,
        justificacion: `Devolución a proveedor ${proveedor.razon_social}: ${datos.motivo}`,
      },
      ip,
    )

    await registrarEvento(
      db,
      {
        usuario_id: usuarioId,
        accion: ACCION_BITACORA_DEVOLUCION,
        descripcion: `Devolución de ${datos.cantidad} de ${producto.nombre} a ${proveedor.razon_social}. Movimiento #${ajuste.movimientoId}. Stock ${ajuste.stockAnterior} → ${ajuste.stockResultante}.`,
      },
      ip,
    )

    // La BD calcula la diferencia con el stock que tiene bloqueado al momento del ajuste.
    // Si cambió respecto a lo leído, el movimiento ya quedó con una cantidad distinta a la pedida.
    if (Math.abs(ajuste.stockAnterior - stockLeido) > 0.001) {
      throw new ErrorCompras(
        `El stock cambió durante la devolución (leído ${stockLeido}, anterior ${ajuste.stockAnterior}). ` +
          `El movimiento #${ajuste.movimientoId} ya quedó registrado: revise el kárdex antes de continuar.`,
      )
    }

    return {
      movimientoId: ajuste.movimientoId,
      producto: ajuste.producto,
      cantidad: datos.cantidad,
      stockAnterior: ajuste.stockAnterior,
      stockResultante: ajuste.stockResultante,
    }
  }
}
