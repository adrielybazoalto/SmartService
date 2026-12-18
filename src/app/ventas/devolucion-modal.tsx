'use client';

import { useEffect, useMemo, useState } from 'react';
import { obtenerVentaParaDevolucionAction, registrarDevolucionClienteAction } from '@/app/actions/ventas';
import type { VentaParaDevolucion } from '@/backend/ventas';

type Props = {
  ventaId: number;
  onClose: () => void;
  onOk: (mensaje: string) => void;
};

const bs = (n: number) =>
  `Bs ${Number(n || 0).toLocaleString('es-BO', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const cantFmt = (n: number, fraccionable: boolean) =>
  Number(n || 0).toLocaleString('es-BO', {
    minimumFractionDigits: fraccionable ? 2 : 0,
    maximumFractionDigits: fraccionable ? 2 : 0,
  });

export default function DevolucionModal({ ventaId, onClose, onOk }: Props) {
  const [venta, setVenta] = useState<VentaParaDevolucion | null>(null);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [motivo, setMotivo] = useState('');
  const [cantidades, setCantidades] = useState<Record<number, string>>({});
  const [guardando, setGuardando] = useState(false);

  useEffect(() => {
    let vivo = true;
    (async () => {
      setCargando(true);
      setError(null);
      const res = await obtenerVentaParaDevolucionAction(ventaId);
      if (!vivo) return;
      if (!res.ok) {
        setError(res.error);
        setVenta(null);
      } else {
        setVenta(res.data);
        const init: Record<number, string> = {};
        for (const d of res.data.detalles) init[d.detalle_venta_id] = '';
        setCantidades(init);
      }
      setCargando(false);
    })();
    return () => { vivo = false; };
  }, [ventaId]);

  const lineas = useMemo(() => {
    if (!venta) return [];
    return venta.detalles.map((d) => {
      const raw = cantidades[d.detalle_venta_id] ?? '';
      const cant = raw === '' ? 0 : Number(raw);
      const cantValida = Number.isFinite(cant) ? cant : 0;
      const subtotal = Math.max(0, cantValida) * d.precio_unitario;
      return { ...d, cant: cantValida, raw, subtotal };
    });
  }, [venta, cantidades]);

  const totalReembolso = useMemo(
    () => lineas.reduce((s, l) => s + (l.cant > 0 ? l.subtotal : 0), 0),
    [lineas]
  );

  const seleccionadas = lineas.filter((l) => l.cant > 0);

  const validar = (): string | null => {
    if (!venta) return 'No se pudo cargar la venta.';
    if (venta.estado !== 'EMITIDA') return 'Solo se pueden devolver ventas emitidas.';
    if (seleccionadas.length === 0) return 'Indique la cantidad a devolver en al menos un producto.';
    for (const l of seleccionadas) {
      if (!Number.isFinite(l.cant) || l.cant <= 0) return `Cantidad inválida para ${l.producto_nombre}.`;
      const fraccionable = String(l.unidad_medida ?? '').toUpperCase() !== 'UNIDAD';
      if (!fraccionable && !Number.isInteger(l.cant)) {
        return `${l.producto_nombre} es UNIDAD: la cantidad debe ser entera.`;
      }
      if (fraccionable && Math.abs(l.cant * 100 - Math.round(l.cant * 100)) > 1e-6) {
        return `La cantidad de ${l.producto_nombre} admite máximo 2 decimales.`;
      }
      if (l.cant > l.cantidad_disponible) {
        return `La cantidad a devolver de "${l.producto_nombre}" supera lo disponible (${l.cantidad_disponible}).`;
      }
    }
    if (motivo.trim().length < 5) return 'Ingrese el motivo de la devolución (mínimo 5 caracteres).';
    return null;
  };

  const confirmar = async () => {
    const msg = validar();
    if (msg) { setError(msg); return; }
    setError(null);
    setGuardando(true);
    const res = await registrarDevolucionClienteAction({
      ventaId,
      motivo: motivo.trim(),
      items: seleccionadas.map((l) => ({ detalleVentaId: l.detalle_venta_id, cantidad: l.cant })),
    });
    setGuardando(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    onOk(res.mensaje);
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 p-4">
      <div className="w-full max-w-3xl rounded-2xl bg-white shadow-xl border border-slate-200 max-h-[90vh] overflow-hidden flex flex-col">
        <div className="flex items-center justify-between gap-4 border-b px-5 py-4">
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="text-base font-semibold text-slate-800">Registrar devolución de cliente</h3>
              <span className="inline-flex items-center rounded-full border border-teal-200 bg-teal-50 px-3 py-1 text-xs font-semibold tracking-wide text-teal-800">CU22 · Devolución de cliente</span>
            </div>
            <p className="text-xs text-slate-500">Reingresa productos al inventario y descuenta el reembolso del turno de caja abierto.</p>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100">Cerrar</button>
        </div>

        <div className="overflow-auto p-5 space-y-4">
          {cargando && <p className="text-sm text-slate-500">Cargando venta...</p>}
          {error && <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{error}</div>}

          {venta && (
            <>
              <div className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
                <div><p className="text-xs text-slate-500">Comprobante</p><p className="font-medium text-slate-800">{venta.nro_comprobante || `#${venta.venta_id}`}</p></div>
                <div><p className="text-xs text-slate-500">Cliente</p><p className="font-medium text-slate-800">{venta.cliente_nombre}</p></div>
                <div><p className="text-xs text-slate-500">Estado</p><p className="font-medium text-slate-800">{venta.estado}</p></div>
                <div><p className="text-xs text-slate-500">Venta</p><p className="font-medium text-slate-800">#{venta.venta_id}</p></div>
              </div>

              <div className="overflow-x-auto rounded-xl border border-slate-200">
                <table className="min-w-full text-sm">
                  <thead className="bg-slate-50 text-slate-600">
                    <tr>
                      <th className="px-3 py-2 text-left font-medium">Producto</th>
                      <th className="px-3 py-2 text-right font-medium">Vendido</th>
                      <th className="px-3 py-2 text-right font-medium">Ya devuelto</th>
                      <th className="px-3 py-2 text-right font-medium">Disponible</th>
                      <th className="px-3 py-2 text-right font-medium">P. unit.</th>
                      <th className="px-3 py-2 text-right font-medium">Cant. a devolver</th>
                      <th className="px-3 py-2 text-right font-medium">Reembolso</th>
                    </tr>
                  </thead>
                  <tbody>
                    {lineas.map((l) => (
                      <tr key={l.detalle_venta_id} className="border-t border-slate-100">
                        <td className="px-3 py-2 text-slate-800">{l.producto_nombre}</td>
                        <td className="px-3 py-2 text-right text-slate-600">{cantFmt(l.cantidad_vendida, String(l.unidad_medida ?? '').toUpperCase() !== 'UNIDAD')}</td>
                        <td className="px-3 py-2 text-right text-slate-600">{cantFmt(l.cantidad_ya_devuelta, String(l.unidad_medida ?? '').toUpperCase() !== 'UNIDAD')}</td>
                        <td className="px-3 py-2 text-right text-slate-600">{cantFmt(l.cantidad_disponible, String(l.unidad_medida ?? '').toUpperCase() !== 'UNIDAD')}</td>
                        <td className="px-3 py-2 text-right text-slate-600">{bs(l.precio_unitario)}</td>
                        <td className="px-3 py-2 text-right">
                          <input
                            type="number"
                            min={0}
                            max={l.cantidad_disponible}
                            step={String(l.unidad_medida ?? '').toUpperCase() === 'UNIDAD' ? '1' : '0.01'}
                            disabled={l.cantidad_disponible <= 0 || guardando}
                            value={l.raw}
                            onChange={(e) => setCantidades((prev) => ({ ...prev, [l.detalle_venta_id]: e.target.value }))}
                            className="w-24 rounded-lg border border-slate-300 px-2 py-1 text-right text-sm disabled:bg-slate-100"
                            placeholder="0"
                          />
                        </td>
                        <td className="px-3 py-2 text-right font-medium text-slate-800">{bs(l.cant > 0 ? l.subtotal : 0)}</td>
                      </tr>
                    ))}
                    {lineas.length === 0 && (
                      <tr><td colSpan={7} className="px-3 py-6 text-center text-slate-500">La venta no tiene productos para devolver.</td></tr>
                    )}
                  </tbody>
                </table>
              </div>

              <div>
                <label className="mb-1 block text-sm font-medium text-slate-700">Motivo de la devolución <span className="text-red-500">*</span></label>
                <textarea
                  value={motivo}
                  onChange={(e) => setMotivo(e.target.value)}
                  rows={3}
                  maxLength={500}
                  disabled={guardando}
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm outline-none focus:border-teal-500 focus:ring-2 focus:ring-teal-100"
                  placeholder="Ej.: Producto defectuoso, cliente devolvió dentro del plazo..."
                />
                <p className="mt-1 text-xs text-slate-500">Mínimo 5 caracteres.</p>
              </div>

              <div className="flex items-center justify-between rounded-xl bg-slate-50 border border-slate-200 px-4 py-3">
                <div>
                  <p className="text-xs text-slate-500">Total a reembolsar</p>
                  <p className={`text-lg font-semibold ${totalReembolso > 0 ? 'text-slate-900' : 'text-slate-400'}`}>{bs(totalReembolso)}</p>
                </div>
                <p className="text-xs text-slate-500">Se descontará del efectivo esperado del turno de caja abierto.</p>
              </div>
            </>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t px-5 py-4">
          <button type="button" onClick={onClose} disabled={guardando} className="rounded-xl border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50">Cancelar</button>
          <button
            type="button"
            onClick={confirmar}
            disabled={guardando || cargando || !venta || venta.estado !== 'EMITIDA' || totalReembolso <= 0 || motivo.trim().length < 5}
            className="rounded-xl bg-teal-700 px-4 py-2 text-sm font-medium text-white hover:bg-teal-800 disabled:opacity-50"
          >
            {guardando ? 'Registrando...' : 'Confirmar devolución'}
          </button>
        </div>
      </div>
    </div>
  );
}
