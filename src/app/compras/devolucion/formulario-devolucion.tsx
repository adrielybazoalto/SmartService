'use client'

import { useRouter } from 'next/navigation'
import { useState, useTransition, type FormEvent } from 'react'
import { listarProductosCompraAction, registrarDevolucionAction } from '@/app/actions/compras'
import type { ProductoCompraDTO, ProveedorCompraDTO } from '@/backend/compras/types'
import { formatoCantidad } from '../../inventario/formato'

/**
 * Formulario de CU21: proveedor → producto vinculado (con su stock) → cantidad
 * y motivo. Toda la validación real ocurre en registrarDevolucionAction.
 */
export function FormularioDevolucion({ proveedores }: { proveedores: ProveedorCompraDTO[] }) {
  const router = useRouter()
  const [proveedorId, setProveedorId] = useState('')
  const [productos, setProductos] = useState<ProductoCompraDTO[]>([])
  const [productoId, setProductoId] = useState('')
  const [cantidad, setCantidad] = useState('')
  const [motivo, setMotivo] = useState('')
  const [cargandoProductos, setCargandoProductos] = useState(false)
  const [mensaje, setMensaje] = useState<{ tipo: 'ok' | 'error'; texto: string } | null>(null)
  const [pendiente, iniciar] = useTransition()

  const productoSeleccionado = productos.find((p) => String(p.id) === productoId)

  async function cargarProductos(proveedor: string) {
    setProductos([])
    setProductoId('')
    if (!proveedor) return
    setCargandoProductos(true)
    const r = await listarProductosCompraAction({ proveedor_id: Number(proveedor) })
    setCargandoProductos(false)
    if (r.ok) setProductos(r.data)
    else setMensaje({ tipo: 'error', texto: r.mensaje })
  }

  function cambiarProveedor(valor: string) {
    setProveedorId(valor)
    setMensaje(null)
    void cargarProductos(valor)
  }

  function enviar(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setMensaje(null)
    iniciar(async () => {
      const r = await registrarDevolucionAction({
        proveedor_id: Number(proveedorId),
        producto_id: Number(productoId),
        cantidad: Number(cantidad),
        motivo,
      })
      if (r.ok) {
        setMensaje({ tipo: 'ok', texto: `${r.mensaje} Movimiento #${r.data.movimientoId}.` })
        setCantidad('')
        setMotivo('')
        await cargarProductos(proveedorId)
        router.refresh()
      } else {
        setMensaje({ tipo: 'error', texto: r.mensaje })
      }
    })
  }

  const listo = Boolean(proveedorId && productoId && cantidad && motivo.trim().length >= 5)

  return (
    <form onSubmit={enviar} className="tarjeta flex flex-col gap-5 p-5 sm:p-6" noValidate>
      <div className="flex flex-col gap-1.5">
        <label htmlFor="devolucion-proveedor" className="text-sm font-semibold text-slate-700">
          Proveedor <span className="text-rose-500">*</span>
        </label>
        <select
          id="devolucion-proveedor"
          className="campo-select"
          value={proveedorId}
          onChange={(e) => cambiarProveedor(e.target.value)}
          disabled={pendiente}
        >
          <option value="">Seleccione un proveedor</option>
          {proveedores.map((p) => (
            <option key={p.id} value={p.id}>
              {p.razonSocial}
            </option>
          ))}
        </select>
      </div>

      <div className="flex flex-col gap-1.5">
        <label htmlFor="devolucion-producto" className="text-sm font-semibold text-slate-700">
          Producto <span className="text-rose-500">*</span>
        </label>
        <select
          id="devolucion-producto"
          className="campo-select"
          value={productoId}
          onChange={(e) => setProductoId(e.target.value)}
          disabled={pendiente || cargandoProductos || !proveedorId}
        >
          <option value="">
            {cargandoProductos ? 'Cargando productos…' : proveedorId ? 'Seleccione un producto' : 'Primero seleccione el proveedor'}
          </option>
          {productos.map((p) => (
            <option key={p.id} value={p.id}>
              {p.nombre} (stock {formatoCantidad(p.stockDisponible)})
            </option>
          ))}
        </select>
        {proveedorId && !cargandoProductos && productos.length === 0 && (
          <p className="text-xs text-slate-500">Este proveedor no tiene productos vinculados en el catálogo.</p>
        )}
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <label htmlFor="devolucion-cantidad" className="text-sm font-semibold text-slate-700">
            Cantidad a devolver <span className="text-rose-500">*</span>
          </label>
          <input
            id="devolucion-cantidad"
            type="number"
            inputMode="decimal"
            min="0"
            step="0.01"
            className="campo-input"
            value={cantidad}
            onChange={(e) => setCantidad(e.target.value)}
            disabled={pendiente || !productoId}
          />
          {productoSeleccionado && (
            <p className="text-xs text-slate-500">Stock disponible: {formatoCantidad(productoSeleccionado.stockDisponible)}</p>
          )}
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        <label htmlFor="devolucion-motivo" className="text-sm font-semibold text-slate-700">
          Motivo <span className="text-rose-500">*</span>
        </label>
        <textarea
          id="devolucion-motivo"
          className="campo-input"
          rows={3}
          maxLength={300}
          placeholder="Ej.: llegó defectuoso, no corresponde al pedido"
          value={motivo}
          onChange={(e) => setMotivo(e.target.value)}
          disabled={pendiente}
        />
      </div>

      {mensaje && (
        <p role={mensaje.tipo === 'error' ? 'alert' : 'status'} className={mensaje.tipo === 'error' ? 'mensaje-error' : 'mensaje-exito'}>
          {mensaje.tipo === 'error' ? '⚠ ' : '✓ '}
          {mensaje.texto}
        </p>
      )}

      <div className="flex justify-end">
        <button type="submit" className="btn-primario" disabled={!listo || pendiente}>
          {pendiente ? 'Registrando…' : 'Registrar devolución'}
        </button>
      </div>
    </form>
  )
}
