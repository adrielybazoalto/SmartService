-- =====================================================================
--  SmartService - CU22 Registrar Devoluciones de Clientes en Mostrador
--  Capa de datos (PostgreSQL / Supabase)
--
--  PROPUESTA: ejecutar en Supabase SOLO con autorizacion.
--  (SQL Editor > New query > pegar > Run). Idempotente.
--
--  Contiene:
--   1. Tablas devolucion_cliente / devolucion_cliente_detalle (registro
--      de devoluciones y control de cantidades ya devueltas por detalle).
--   2. fn_registrar_devolucion_cliente: transaccion atomica (valida caja
--      abierta del usuario, venta EMITIDA, cantidades; reingresa stock,
--      inserta kardex ENTRADA_OTRA, descuenta efectivo esperado de la caja
--      abierta y registra bitacora).
--   3. Actualiza fn_cerrar_caja para restar devoluciones en efectivo del
--      turno al calcular el efectivo esperado.
--
--  No modifica constraints existentes. No borra datos.
-- =====================================================================

BEGIN;

-- ---------------------------------------------------------------------
-- 1. Tablas de devolucion (aditivas)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.devolucion_cliente (
  id               SERIAL PRIMARY KEY,
  venta_id         INTEGER NOT NULL REFERENCES public.venta(id) ON DELETE RESTRICT,
  caja_id          INTEGER NOT NULL REFERENCES public.caja(id)  ON DELETE RESTRICT,
  usuario_id       INTEGER NOT NULL REFERENCES public.usuario(id) ON DELETE RESTRICT,
  fecha            TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  motivo           TEXT NOT NULL,
  total_reembolso  NUMERIC(12,2) NOT NULL DEFAULT 0,
  correlativo      VARCHAR(30) NOT NULL,
  CONSTRAINT chk_dev_cli_total CHECK (total_reembolso >= 0)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_devolucion_cliente_correlativo
  ON public.devolucion_cliente (correlativo);

CREATE INDEX IF NOT EXISTS idx_devolucion_cliente_venta
  ON public.devolucion_cliente (venta_id);
CREATE INDEX IF NOT EXISTS idx_devolucion_cliente_caja
  ON public.devolucion_cliente (caja_id);

CREATE TABLE IF NOT EXISTS public.devolucion_cliente_detalle (
  id                SERIAL PRIMARY KEY,
  devolucion_id     INTEGER NOT NULL REFERENCES public.devolucion_cliente(id) ON DELETE CASCADE,
  detalle_venta_id  INTEGER NOT NULL REFERENCES public.detalle_venta(id) ON DELETE RESTRICT,
  producto_id       INTEGER NOT NULL REFERENCES public.producto(id) ON DELETE RESTRICT,
  cantidad          NUMERIC(10,2) NOT NULL,
  precio_unitario   NUMERIC(10,2) NOT NULL,
  subtotal          NUMERIC(12,2) NOT NULL,
  CONSTRAINT chk_dev_cli_det_cantidad CHECK (cantidad > 0),
  CONSTRAINT chk_dev_cli_det_precio   CHECK (precio_unitario >= 0),
  CONSTRAINT chk_dev_cli_det_subtotal CHECK (subtotal >= 0)
);

CREATE INDEX IF NOT EXISTS idx_dev_cli_det_devolucion
  ON public.devolucion_cliente_detalle (devolucion_id);
CREATE INDEX IF NOT EXISTS idx_dev_cli_det_detalle_venta
  ON public.devolucion_cliente_detalle (detalle_venta_id);

-- Permisos para el cliente de servicio (RPC/consultas desde backend).
GRANT SELECT, INSERT, UPDATE, DELETE ON public.devolucion_cliente TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.devolucion_cliente_detalle TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.devolucion_cliente_id_seq TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.devolucion_cliente_detalle_id_seq TO service_role;

-- ---------------------------------------------------------------------
-- 2. Funcion atomica de registro de devolucion
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_registrar_devolucion_cliente(
  p_usuario_id  INTEGER,
  p_venta_id    INTEGER,
  p_items       JSONB,
  p_motivo      TEXT,
  p_ip          TEXT DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caja        RECORD;
  v_venta       RECORD;
  v_motivo      TEXT := btrim(COALESCE(p_motivo, ''));
  v_dev_id      INTEGER;
  v_anio        TEXT := to_char((now() AT TIME ZONE 'America/La_Paz')::date, 'YYYY');
  v_seq         INTEGER;
  v_correlativo TEXT;
  v_total       NUMERIC(12,2) := 0;
  v_item        JSONB;
  v_det_id      INTEGER;
  v_cant        NUMERIC(10,2);
  v_det         RECORD;
  v_ya_dev      NUMERIC(10,2);
  v_disp        NUMERIC(10,2);
  v_subtotal    NUMERIC(12,2);
  v_prod        RECORD;
  v_stock_ant   NUMERIC(12,2);
  v_stock_nuevo NUMERIC(12,2);
  v_doc         TEXT;
BEGIN
  IF p_usuario_id IS NULL THEN
    RAISE EXCEPTION 'Sesion invalida';
  END IF;
  IF char_length(v_motivo) < 5 THEN
    RAISE EXCEPTION 'El motivo de la devolucion es obligatorio (minimo 5 caracteres)';
  END IF;
  IF char_length(v_motivo) > 500 THEN
    RAISE EXCEPTION 'El motivo no puede superar 500 caracteres';
  END IF;
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'Seleccione al menos un producto para devolver';
  END IF;

  -- Caja abierta del usuario (debe ser la suya)
  SELECT * INTO v_caja
    FROM public.caja
   WHERE usuario_id = p_usuario_id AND estado = 'ABIERTA'
   ORDER BY id DESC
   LIMIT 1
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Debe abrir un turno de caja antes de registrar la devolucion';
  END IF;

  -- Venta emitida
  SELECT * INTO v_venta
    FROM public.venta
   WHERE id = p_venta_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'La venta no existe';
  END IF;
  IF v_venta.estado <> 'EMITIDA' THEN
    RAISE EXCEPTION 'Solo se pueden devolver ventas emitidas';
  END IF;

  -- Correlativo
  PERFORM pg_advisory_xact_lock(hashtext('devolucion_cliente_correlativo'));
  SELECT COALESCE(MAX(split_part(correlativo, '-', 3)::INTEGER), 0) + 1 INTO v_seq
    FROM public.devolucion_cliente
   WHERE correlativo ~ ('^DC-' || v_anio || '-[0-9]+$');
  v_correlativo := 'DC-' || v_anio || '-' || lpad(v_seq::TEXT, 5, '0');
  v_doc := v_correlativo;

  -- Validar items y calcular total
  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items)
  LOOP
    v_det_id := NULLIF(btrim(COALESCE(v_item->>'detalle_venta_id', '')), '')::INTEGER;
    v_cant   := NULLIF(btrim(COALESCE(v_item->>'cantidad', '')), '')::NUMERIC;
    IF v_det_id IS NULL OR v_cant IS NULL THEN
      RAISE EXCEPTION 'Item de devolucion invalido';
    END IF;
    IF v_cant <= 0 THEN
      RAISE EXCEPTION 'La cantidad a devolver debe ser mayor a 0';
    END IF;
    IF v_cant <> round(v_cant, 2) THEN
      RAISE EXCEPTION 'La cantidad admite como maximo 2 decimales';
    END IF;

    SELECT dv.id, dv.venta_id, dv.producto_id, dv.cantidad, dv.precio_unitario,
           p.nombre AS producto_nombre
      INTO v_det
      FROM public.detalle_venta dv
      JOIN public.producto p ON p.id = dv.producto_id
     WHERE dv.id = v_det_id
     FOR UPDATE OF dv;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'El detalle de venta % no existe', v_det_id;
    END IF;
    IF v_det.venta_id <> v_venta.id THEN
      RAISE EXCEPTION 'El producto "%" no pertenece a la venta seleccionada', v_det.producto_nombre;
    END IF;
    IF v_det.producto_id IS NULL THEN
      RAISE EXCEPTION 'El item seleccionado no corresponde a un producto';
    END IF;

    SELECT COALESCE(SUM(dcd.cantidad), 0) INTO v_ya_dev
      FROM public.devolucion_cliente_detalle dcd
      JOIN public.devolucion_cliente dc ON dc.id = dcd.devolucion_id
     WHERE dcd.detalle_venta_id = v_det_id;

    v_disp := round(v_det.cantidad - v_ya_dev, 2);
    IF v_cant > v_disp THEN
      RAISE EXCEPTION 'La cantidad a devolver de "%" supera lo disponible (%). Ya devuelto: %',
        v_det.producto_nombre, v_disp, v_ya_dev;
    END IF;

    v_subtotal := round(v_cant * v_det.precio_unitario, 2);
    v_total := round(v_total + v_subtotal, 2);
  END LOOP;

  IF v_total < 0 THEN
    RAISE EXCEPTION 'El total a reembolsar no es valido';
  END IF;

  -- Cabecera devolucion
  INSERT INTO public.devolucion_cliente (venta_id, caja_id, usuario_id, motivo, total_reembolso, correlativo)
  VALUES (v_venta.id, v_caja.id, p_usuario_id, v_motivo, v_total, v_correlativo)
  RETURNING id INTO v_dev_id;

  -- Detalles + kardex + stock
  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items)
  LOOP
    v_det_id := (v_item->>'detalle_venta_id')::INTEGER;
    v_cant   := round((v_item->>'cantidad')::NUMERIC, 2);

    SELECT dv.id, dv.venta_id, dv.producto_id, dv.cantidad, dv.precio_unitario,
           p.nombre AS producto_nombre
      INTO v_det
      FROM public.detalle_venta dv
      JOIN public.producto p ON p.id = dv.producto_id
     WHERE dv.id = v_det_id;

    v_subtotal := round(v_cant * v_det.precio_unitario, 2);

    INSERT INTO public.devolucion_cliente_detalle
      (devolucion_id, detalle_venta_id, producto_id, cantidad, precio_unitario, subtotal)
    VALUES
      (v_dev_id, v_det.id, v_det.producto_id, v_cant, v_det.precio_unitario, v_subtotal);

    SELECT id, nombre, stock_disponible
      INTO v_prod
      FROM public.producto
     WHERE id = v_det.producto_id
     FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'El producto % no existe', v_det.producto_id;
    END IF;

    v_stock_ant := COALESCE(v_prod.stock_disponible, 0);
    v_stock_nuevo := round(v_stock_ant + v_cant, 2);

    PERFORM set_config('smartservice.kardex', '1', true);
    UPDATE public.producto
       SET stock_disponible = v_stock_nuevo
     WHERE id = v_det.producto_id;
    PERFORM set_config('smartservice.kardex', '', true);

    INSERT INTO public.movimiento_kardex (
      producto_id, usuario_id, tipo_movimiento, motivo,
      cantidad, stock_anterior, stock_resultante,
      documento, origen_movimiento, observacion
    ) VALUES (
      v_det.producto_id,
      p_usuario_id,
      'ENTRADA',
      'ENTRADA_OTRA',
      v_cant,
      v_stock_ant,
      v_stock_nuevo,
      v_doc,
      'DEVOLUCION_CLIENTE',
      left('Devolucion cliente venta #' || v_venta.id || ' (' || COALESCE(v_venta.nro_comprobante, '') || '): ' || v_motivo, 1000)
    );
  END LOOP;

  -- Bitacora
  INSERT INTO public.bitacora (usuario_id, accion, descripcion, ip)
  VALUES (
    p_usuario_id,
    'REGISTRAR_DEVOLUCION_CLIENTE',
    'Devolucion ' || v_correlativo || ' de venta #' || v_venta.id || ' (' || COALESCE(v_venta.nro_comprobante, '') || ') por Bs ' || v_total || '. Motivo: ' || v_motivo,
    NULLIF(btrim(COALESCE(p_ip, '')), '')
  );

  RETURN jsonb_build_object(
    'devolucion_id', v_dev_id,
    'correlativo', v_correlativo,
    'venta_id', v_venta.id,
    'caja_id', v_caja.id,
    'total_reembolso', v_total
  );
END;
$$;

-- ---------------------------------------------------------------------
-- 3. Cerrar caja: descuenta devoluciones en efectivo del turno
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_cerrar_caja(
  p_usuario_id  INTEGER,
  p_monto_real  NUMERIC,
  p_observacion TEXT DEFAULT NULL,
  p_caja_id     INTEGER DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
AS $$
DECLARE
  v_caja        RECORD;
  v_real        NUMERIC(12,2) := round(p_monto_real, 2);
  v_efectivo    NUMERIC(12,2);
  v_devoluciones NUMERIC(12,2) := 0;
  v_esperado    NUMERIC(12,2);
  v_diferencia  NUMERIC(12,2);
  v_obs         TEXT := NULLIF(btrim(COALESCE(p_observacion, '')), '');
BEGIN
  IF v_real IS NULL OR v_real < 0 THEN
    RAISE EXCEPTION 'Ingrese el efectivo contado (monto mayor o igual a 0)';
  END IF;

  IF p_caja_id IS NOT NULL THEN
    SELECT * INTO v_caja FROM public.caja WHERE id = p_caja_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'La caja no existe'; END IF;
    IF v_caja.usuario_id <> p_usuario_id THEN
      RAISE EXCEPTION 'No tiene permiso para cerrar la caja de otro usuario';
    END IF;
    IF v_caja.estado <> 'ABIERTA' THEN RAISE EXCEPTION 'La caja ya esta cerrada'; END IF;
  ELSE
    SELECT * INTO v_caja FROM public.caja
     WHERE usuario_id = p_usuario_id AND estado = 'ABIERTA' FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'No tiene una caja abierta para cerrar'; END IF;
  END IF;

  SELECT COALESCE(SUM(total), 0) INTO v_efectivo
    FROM public.venta
   WHERE caja_id = v_caja.id AND estado = 'EMITIDA' AND tipo_pago = 'EFECTIVO';

  -- CU22: reembolsos en efectivo por devoluciones del turno reducen lo esperado.
  IF to_regclass('public.devolucion_cliente') IS NOT NULL THEN
    SELECT COALESCE(SUM(total_reembolso), 0) INTO v_devoluciones
      FROM public.devolucion_cliente
     WHERE caja_id = v_caja.id;
  END IF;

  v_esperado   := round(v_caja.monto_inicial + v_efectivo - v_devoluciones, 2);
  v_diferencia := round(v_real - v_esperado, 2);

  UPDATE public.caja
     SET estado = 'CERRADA',
         fecha_cierre = CURRENT_TIMESTAMP,
         monto_final_sistema = v_esperado,
         monto_final_real = v_real,
         monto_diferencia = v_diferencia,
         observacion_cierre = v_obs
   WHERE id = v_caja.id
  RETURNING * INTO v_caja;

  RETURN jsonb_build_object(
    'caja', to_jsonb(v_caja),
    'esperado', v_esperado,
    'real', v_real,
    'diferencia', v_diferencia
  );
END;
$$;

COMMIT;

NOTIFY pgrst, 'reload schema';
