import Link from 'next/link'
import { listarProveedoresCompraAction } from '@/app/actions/compras'
import { obtenerCapacidadesCompras } from '../acceso'
import { FormularioDevolucion } from './formulario-devolucion'

export const metadata = {
  title: 'Registrar devolución a proveedor — SmartService',
}

/** Insignia del caso de uso CU21 (misma forma que las de CU15 y CU16). */
function InsigniaCU21() {
  const partes = ['P2: GESTIÓN COMERCIAL, CLIENTES, CATÁLOGO Y VENTAS', 'CU21', 'REGISTRAR DEVOLUCIONES DE PRODUCTOS A PROVEEDORES']
  return (
    <span className="inline-flex w-fit flex-wrap items-center gap-x-1.5 gap-y-0.5 rounded-md border border-lime-200 bg-lime-100 px-2.5 py-1 text-xs font-semibold uppercase tracking-wider text-lime-700 print:hidden">
      {partes.map((parte, i) => (
        <span key={parte} className="inline-flex items-center gap-x-1.5">
          {i > 0 && (
            <span aria-hidden="true" className="text-lime-500">
              •
            </span>
          )}
          {parte}
        </span>
      ))}
    </span>
  )
}

/**
 * CU21 — Registrar devoluciones de productos a proveedores (extiende CU15).
 * Requiere CREAR en Compras; la acción del servidor vuelve a verificarlo.
 */
export default async function DevolucionPage() {
  const { registrar } = await obtenerCapacidadesCompras()
  const proveedores = registrar ? await listarProveedoresCompraAction() : null

  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-6 p-4 sm:p-6 lg:p-8">
      <div>
        <Link href="/compras" className="text-sm font-medium text-slate-500 hover:text-slate-800">
          ← Volver a compras
        </Link>
      </div>

      <header className="tarjeta flex flex-col gap-1.5 p-5 sm:p-6">
        <InsigniaCU21 />
        <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900">Registrar devolución a proveedor</h1>
        <p className="text-sm text-slate-500">
          Devuelva al proveedor productos comprados que no son conformes. El stock se descuenta y el movimiento queda en el kárdex.
          Los campos con <span className="text-rose-500">*</span> son obligatorios.
        </p>
      </header>

      {!registrar ? (
        <p role="alert" className="mensaje-error">
          ⚠ Tu rol no tiene permiso para registrar devoluciones.
        </p>
      ) : !proveedores?.ok ? (
        <p role="alert" className="mensaje-error">
          ⚠ {proveedores?.mensaje ?? 'No se pudieron cargar los proveedores.'}
        </p>
      ) : (
        <FormularioDevolucion proveedores={proveedores.data} />
      )}
    </main>
  )
}
