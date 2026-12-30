-- ============================================================================
-- schema_v33_launch_hardening.sql
-- Phase 4: P0 Launch Hardening — Separate Order/Payment States, Idempotency,
-- Manual bKash TrxID Uniqueness, Safe Auto-Release, Verification & Refund
-- Ledger, Strict Reviews RLS (BD Digital Commerce Guidelines), & Keepalive.
-- Apply in Supabase SQL Editor AFTER schema_v32_growth_foundation.sql.
-- ============================================================================

-- 1. Product spec columns for rich PDP compliance
ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS fabric_type TEXT,
  ADD COLUMN IF NOT EXISTS piece_lengths JSONB DEFAULT '{}'::JSONB,
  ADD COLUMN IF NOT EXISTS color_note TEXT,
  ADD COLUMN IF NOT EXISTS origin_country TEXT DEFAULT 'Bangladesh';

-- 2. Orders idempotency, manual bKash TrxID, & normalized payment metadata
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS idempotency_key TEXT,
  ADD COLUMN IF NOT EXISTS payment_trx_id TEXT,
  ADD COLUMN IF NOT EXISTS payment_sender_number TEXT,
  ADD COLUMN IF NOT EXISTS payment_submitted_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS payment_verified_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS payment_verified_at TIMESTAMPTZ;

-- Partial UNIQUE index: double-tapping Place Order ALWAYS resolves to one order
CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_idempotency_key_unique
  ON public.orders (idempotency_key)
  WHERE idempotency_key IS NOT NULL;

-- Partial UNIQUE index: one TrxID can NEVER pay two active orders
CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_payment_trx_id_unique
  ON public.orders (upper(btrim(payment_trx_id)))
  WHERE payment_trx_id IS NOT NULL AND lower(payment_status) <> 'refunded';

-- 3. Order Refunds Ledger Table
CREATE TABLE IF NOT EXISTS public.order_refunds (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES public.orders(id) ON DELETE RESTRICT,
  amount_bdt NUMERIC(12,2) NOT NULL CHECK (amount_bdt > 0),
  reason TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('bkash', 'nagad', 'bank', 'cash', 'other')),
  refund_trx_id TEXT,
  restocked BOOLEAN NOT NULL DEFAULT FALSE,
  processed_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_order_refunds_order_id ON public.order_refunds (order_id);

ALTER TABLE public.order_refunds ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "admin_manage_order_refunds" ON public.order_refunds;
CREATE POLICY "admin_manage_order_refunds" ON public.order_refunds
  FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());

-- 4. Keepalive Table (1 row, public SELECT — prevents Supabase Free pause)
CREATE TABLE IF NOT EXISTS public.keepalive (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  last_pinged_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO public.keepalive (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.keepalive ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "public_read_keepalive" ON public.keepalive;
CREATE POLICY "public_read_keepalive" ON public.keepalive
  FOR SELECT USING (true);

-- 5. Strict Reviews RLS (BD Digital Commerce Guidelines 2026)
-- Only verified buyers can submit; staff/owners blocked from self-reviewing; no public DELETE
ALTER TABLE public.reviews ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Enable insert for authenticated users only" ON public.reviews;
DROP POLICY IF EXISTS "verified_buyers_insert_reviews" ON public.reviews;
CREATE POLICY "verified_buyers_insert_reviews" ON public.reviews
  FOR INSERT
  WITH CHECK (
    auth.uid() = user_id
    AND NOT public.is_admin()
    AND EXISTS (
      SELECT 1
      FROM public.orders o
      JOIN public.order_items oi ON oi.order_id = o.id
      WHERE o.user_id = auth.uid()
        AND oi.product_id = reviews.product_id
        AND lower(o.status) IN ('delivered', 'completed')
    )
  );

DROP POLICY IF EXISTS "Enable delete for users based on user_id" ON public.reviews;
DROP POLICY IF EXISTS "deny_public_delete_reviews" ON public.reviews;
DROP POLICY IF EXISTS "Enable delete for admins" ON public.reviews;
-- Reviews remain permanent once published; moderation toggles `status` instead of public deletion.

-- 6. Hardened Authoritative Checkout RPC (`create_order_atomic`)
CREATE OR REPLACE FUNCTION public.create_order_atomic(p_payload JSONB)
RETURNS JSONB AS $$
DECLARE
  v_idempotency_key TEXT;
  v_existing RECORD;
  v_items JSONB;
  v_item JSONB;
  v_pid TEXT;
  v_qty INTEGER;
  v_variant TEXT;
  v_product RECORD;
  v_unit_price NUMERIC;
  v_subtotal NUMERIC := 0;
  v_discount NUMERIC := 0;
  v_shipping_fee NUMERIC := 0;
  v_total_amount NUMERIC := 0;
  v_payment_method TEXT;
  v_status TEXT := 'pending';
  v_payment_status TEXT := 'unpaid';
  v_trx_id TEXT;
  v_sender_number TEXT;
  v_coupon_code TEXT;
  v_coupon RECORD;
  v_applied_coupon_code TEXT := NULL;
  v_user_id UUID;
  v_actor_id UUID;
  v_order_source TEXT;
  v_movement_type TEXT;
  v_division TEXT;
  v_district TEXT;
  v_area TEXT;
  v_area_zone TEXT;
  v_order_id UUID;
  v_line_items JSONB := '[]'::JSONB;
  v_free_shipping_threshold NUMERIC := 3000;
BEGIN
  -- Idempotency check FIRST: duplicate submit ALWAYS returns existing order
  v_idempotency_key := NULLIF(btrim(COALESCE(p_payload->>'idempotency_key', '')), '');
  IF v_idempotency_key IS NOT NULL THEN
    SELECT id, subtotal, shipping_fee, discount_amount, total_amount, status, payment_status, payment_trx_id
    INTO v_existing
    FROM public.orders
    WHERE idempotency_key = v_idempotency_key
    LIMIT 1;

    IF FOUND THEN
      RETURN jsonb_build_object(
        'order_id', v_existing.id,
        'duplicate', true,
        'subtotal', v_existing.subtotal,
        'shipping_fee', v_existing.shipping_fee,
        'discount_amount', v_existing.discount_amount,
        'total_amount', v_existing.total_amount,
        'status', v_existing.status,
        'payment_status', v_existing.payment_status,
        'payment_trx_id', v_existing.payment_trx_id
      );
    END IF;
  END IF;

  v_items := p_payload->'items';
  IF v_items IS NULL OR jsonb_typeof(v_items) <> 'array' OR jsonb_array_length(v_items) = 0 THEN
    RAISE EXCEPTION 'Cart is empty.';
  END IF;

  v_payment_method := lower(COALESCE(p_payload->>'payment_method', 'cod'));
  IF v_payment_method NOT IN ('cod', 'bkash_manual', 'bkash', 'nagad') THEN
    RAISE EXCEPTION 'Unsupported payment method: %', v_payment_method;
  END IF;

  -- Manual bKash TrxID strict validation & uniqueness guard
  IF v_payment_method = 'bkash_manual' THEN
    v_trx_id := upper(btrim(COALESCE(p_payload->>'payment_trx_id', '')));
    v_sender_number := NULLIF(regexp_replace(COALESCE(p_payload->>'payment_sender_number', ''), '\D', '', 'g'), '');
    IF v_trx_id !~ '^[A-Z0-9]{8,14}$' THEN
      RAISE EXCEPTION 'Invalid bKash TrxID format. Expected 8-14 alphanumeric characters.';
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.orders
      WHERE upper(btrim(payment_trx_id)) = v_trx_id
        AND lower(payment_status) <> 'refunded'
    ) THEN
      RAISE EXCEPTION 'This bKash TrxID has already been used for another order.';
    END IF;
    v_status := 'pending';
    v_payment_status := 'submitted';
  END IF;

  -- Optional free shipping threshold from engine_config
  SELECT COALESCE(free_shipping_threshold, 3000)
  INTO v_free_shipping_threshold
  FROM public.engine_config
  WHERE id = 1;
  IF NOT FOUND THEN
    v_free_shipping_threshold := 3000;
  END IF;

  v_user_id := NULLIF(p_payload->>'user_id', '')::UUID;
  v_actor_id := NULLIF(p_payload->>'actor_id', '')::UUID;
  v_order_source := COALESCE(NULLIF(p_payload->>'order_source', ''), 'web');
  v_movement_type := CASE WHEN v_order_source = 'dm_pos' THEN 'dm_sale' ELSE 'web_sale' END;

  -- Lock target products & compute authoritative subtotal strictly from DB
  FOR v_item IN SELECT * FROM jsonb_array_elements(v_items)
  LOOP
    v_pid := COALESCE(v_item->>'product_id', v_item->>'id');
    v_qty := GREATEST(1, COALESCE((v_item->>'quantity')::INTEGER, 1));
    v_variant := NULLIF(btrim(COALESCE(v_item->>'variant', '')), '');

    SELECT * INTO v_product
    FROM public.products
    WHERE id = v_pid
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Product not found: %', v_pid;
    END IF;

    IF COALESCE(v_product.stock, 0) < v_qty AND NOT COALESCE(v_product.allow_preorder, FALSE) THEN
      RAISE EXCEPTION 'Insufficient stock for % (available: %).', v_product.title, COALESCE(v_product.stock, 0);
    END IF;

    v_unit_price := public._parse_price_numeric(v_product.price::TEXT);
    v_subtotal := v_subtotal + (v_unit_price * v_qty);

    v_line_items := v_line_items || jsonb_build_object(
      'product_id', v_product.id,
      'title', v_product.title,
      'sku', v_product.sku,
      'price', v_unit_price,
      'cost_price', COALESCE(v_product.cost_price, 0),
      'quantity', v_qty,
      'variant', v_variant,
      'image_url', v_product.image_url,
      'new_stock', GREATEST(0, COALESCE(v_product.stock, 0) - v_qty)
    );
  END LOOP;

  -- Server-side BD shipping calculation (ignores any client-sent delivery fee)
  v_division := COALESCE(NULLIF(btrim(COALESCE(p_payload->>'division', '')), ''), 'Dhaka');
  v_district := COALESCE(NULLIF(btrim(COALESCE(p_payload->>'district', p_payload->>'city', '')), ''), 'Dhaka');
  v_area := NULLIF(btrim(COALESCE(p_payload->>'area', '')), '');
  v_area_zone := lower(COALESCE(p_payload->>'delivery_zone', ''));

  IF v_subtotal >= v_free_shipping_threshold THEN
    v_shipping_fee := 0;
  ELSIF v_area_zone = 'dhaka_metro' OR (lower(v_district) = 'dhaka' AND COALESCE(v_area, '') NOT ILIKE '%sub-area%') THEN
    v_shipping_fee := 80;
  ELSIF v_area_zone = 'dhaka_sub' OR lower(v_district) IN ('gazipur', 'narayanganj') OR COALESCE(v_area, '') ILIKE '%sub-area%' THEN
    v_shipping_fee := 120;
  ELSE
    v_shipping_fee := 150;
  END IF;

  -- Server-side coupon validation (ignores any client-sent discount)
  v_coupon_code := upper(btrim(COALESCE(p_payload->>'coupon_code', '')));
  IF v_coupon_code <> '' THEN
    SELECT * INTO v_coupon
    FROM public.coupons
    WHERE upper(code) = v_coupon_code
      AND COALESCE(is_active, TRUE) = TRUE
      AND (valid_from IS NULL OR valid_from <= NOW())
      AND (valid_until IS NULL OR valid_until >= NOW())
      AND (usage_limit IS NULL OR COALESCE(used_count, 0) < usage_limit)
    FOR UPDATE;

    IF FOUND AND v_subtotal >= COALESCE(v_coupon.minimum_order_amount, 0) THEN
      v_applied_coupon_code := v_coupon.code;
      IF lower(v_coupon.discount_type) = 'percentage' THEN
        v_discount := ROUND(v_subtotal * (COALESCE(v_coupon.discount_amount, 0) / 100.0), 2);
      ELSE
        v_discount := LEAST(v_subtotal, COALESCE(v_coupon.discount_amount, 0));
      END IF;

      UPDATE public.coupons
      SET used_count = COALESCE(used_count, 0) + 1
      WHERE id = v_coupon.id;
    END IF;
  END IF;

  v_total_amount := GREATEST(0, v_subtotal - v_discount) + v_shipping_fee;

  -- Insert order
  INSERT INTO public.orders (
    user_id,
    full_name,
    phone,
    email,
    address,
    city,
    division,
    district,
    area,
    payment_method,
    status,
    payment_status,
    idempotency_key,
    payment_trx_id,
    payment_sender_number,
    payment_submitted_at,
    subtotal,
    shipping_fee,
    discount_amount,
    vat_amount,
    total_amount,
    coupon_code,
    currency,
    order_notes,
    order_source
  ) VALUES (
    v_user_id,
    COALESCE(NULLIF(btrim(COALESCE(p_payload->>'full_name', '')), ''), 'Guest Customer'),
    COALESCE(NULLIF(btrim(COALESCE(p_payload->>'phone', '')), ''), ''),
    NULLIF(btrim(COALESCE(p_payload->>'email', '')), ''),
    COALESCE(NULLIF(btrim(COALESCE(p_payload->>'address', '')), ''), ''),
    v_district,
    v_division,
    v_district,
    v_area,
    v_payment_method,
    v_status,
    v_payment_status,
    v_idempotency_key,
    v_trx_id,
    v_sender_number,
    CASE WHEN v_payment_method = 'bkash_manual' THEN NOW() ELSE NULL END,
    v_subtotal,
    v_shipping_fee,
    v_discount,
    0,
    v_total_amount,
    v_applied_coupon_code,
    'BDT',
    NULLIF(btrim(COALESCE(p_payload->>'notes', '')), ''),
    v_order_source
  )
  RETURNING id INTO v_order_id;

  -- Insert order_items, decrement stock, and record immutable stock_movements
  FOR v_item IN SELECT * FROM jsonb_array_elements(v_line_items)
  LOOP
    INSERT INTO public.order_items (
      order_id, product_id, title, price, cost_price, quantity, variant, image_url
    ) VALUES (
      v_order_id,
      v_item->>'product_id',
      v_item->>'title',
      (v_item->>'price')::NUMERIC,
      (v_item->>'cost_price')::NUMERIC,
      (v_item->>'quantity')::INTEGER,
      NULLIF(v_item->>'variant', ''),
      v_item->>'image_url'
    );

    UPDATE public.products
    SET stock = (v_item->>'new_stock')::INTEGER
    WHERE id = v_item->>'product_id';

    INSERT INTO public.stock_movements (
      product_id, sku, delta, balance_after, movement_type, reference_id, notes, actor_id
    ) VALUES (
      v_item->>'product_id',
      NULLIF(v_item->>'sku', ''),
      -((v_item->>'quantity')::INTEGER),
      (v_item->>'new_stock')::INTEGER,
      v_movement_type,
      v_order_id::TEXT,
      'Atomic order ' || v_order_id::TEXT,
      v_actor_id
    );
  END LOOP;

  RETURN jsonb_build_object(
    'order_id', v_order_id,
    'duplicate', false,
    'subtotal', v_subtotal,
    'shipping_fee', v_shipping_fee,
    'discount_amount', v_discount,
    'vat_amount', 0,
    'total_amount', v_total_amount,
    'coupon_code', v_applied_coupon_code,
    'status', v_status,
    'payment_status', v_payment_status,
    'payment_trx_id', v_trx_id,
    'items', v_line_items
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

-- 7. SAFE Automatic Unpaid Stock Release
-- CRITICAL: NEVER auto-cancels payment_status = 'submitted' (manual TrxID) or COD!
CREATE OR REPLACE FUNCTION public.release_expired_unpaid_orders(p_minutes INTEGER DEFAULT 30)
RETURNS INTEGER AS $$
DECLARE
  v_ord RECORD;
  v_item RECORD;
  v_released INTEGER := 0;
  v_next_stock INTEGER;
BEGIN
  FOR v_ord IN
    SELECT id, coupon_code
    FROM public.orders
    WHERE lower(payment_status) = 'unpaid'
      AND payment_trx_id IS NULL
      AND lower(payment_method) IN ('bkash', 'nagad')
      AND lower(status) = 'pending'
      AND created_at < NOW() - make_interval(mins => GREATEST(5, COALESCE(p_minutes, 30)))
    FOR UPDATE
  LOOP
    UPDATE public.orders
    SET status = 'cancelled'
    WHERE id = v_ord.id;

    FOR v_item IN SELECT product_id, quantity FROM public.order_items WHERE order_id = v_ord.id
    LOOP
      UPDATE public.products
      SET stock = COALESCE(stock, 0) + v_item.quantity
      WHERE id = v_item.product_id
      RETURNING stock INTO v_next_stock;

      INSERT INTO public.stock_movements (
        product_id, delta, balance_after, movement_type, reference_id, notes
      ) VALUES (
        v_item.product_id, v_item.quantity, COALESCE(v_next_stock, v_item.quantity),
        'adjustment', v_ord.id::TEXT, 'Released expired unpaid gateway reservation'
      );
    END LOOP;

    IF v_ord.coupon_code IS NOT NULL THEN
      UPDATE public.coupons
      SET used_count = GREATEST(0, COALESCE(used_count, 0) - 1)
      WHERE upper(code) = upper(v_ord.coupon_code);
    END IF;

    v_released := v_released + 1;
  END LOOP;

  RETURN v_released;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

-- 8. Founder Manual Payment Verification RPC
CREATE OR REPLACE FUNCTION public.verify_manual_payment(
  p_order_id UUID,
  p_actor_id UUID,
  p_approved BOOLEAN,
  p_note TEXT DEFAULT ''
)
RETURNS JSONB AS $$
DECLARE
  v_ord RECORD;
  v_item RECORD;
  v_next_stock INTEGER;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Only admin staff can verify manual payments.';
  END IF;

  SELECT * INTO v_ord
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order not found: %', p_order_id;
  END IF;

  IF p_approved THEN
    UPDATE public.orders
    SET payment_status = 'verified',
        status = 'confirmed',
        payment_verified_by = COALESCE(p_actor_id, auth.uid()),
        payment_verified_at = NOW()
    WHERE id = p_order_id;

    INSERT INTO public.financial_ledger (entry_type, direction, amount_bdt, order_id, reference, notes)
    VALUES ('revenue', 'in', v_ord.total_amount, p_order_id, COALESCE(v_ord.payment_trx_id, 'MANUAL_BKASH'), COALESCE(p_note, 'Manual bKash TrxID verified'));

    INSERT INTO public.audit_logs (admin_id, action, entity, entity_id, detail)
    VALUES (COALESCE(p_actor_id, auth.uid()), 'verify_manual_payment_approved', 'order', p_order_id::TEXT, 'Approved TrxID ' || COALESCE(v_ord.payment_trx_id, '-') || ' ' || COALESCE(p_note, ''));

    RETURN jsonb_build_object('ok', true, 'order_id', p_order_id, 'status', 'confirmed', 'payment_status', 'verified');
  ELSE
    UPDATE public.orders
    SET payment_status = 'unpaid',
        status = 'cancelled',
        payment_verified_by = COALESCE(p_actor_id, auth.uid()),
        payment_verified_at = NOW()
    WHERE id = p_order_id;

    FOR v_item IN SELECT product_id, quantity FROM public.order_items WHERE order_id = p_order_id
    LOOP
      UPDATE public.products
      SET stock = COALESCE(stock, 0) + v_item.quantity
      WHERE id = v_item.product_id
      RETURNING stock INTO v_next_stock;

      INSERT INTO public.stock_movements (
        product_id, delta, balance_after, movement_type, reference_id, notes, actor_id
      ) VALUES (
        v_item.product_id, v_item.quantity, COALESCE(v_next_stock, v_item.quantity),
        'adjustment', p_order_id::TEXT, 'Restocked after rejected TrxID', COALESCE(p_actor_id, auth.uid())
      );
    END LOOP;

    INSERT INTO public.audit_logs (admin_id, action, entity, entity_id, detail)
    VALUES (COALESCE(p_actor_id, auth.uid()), 'verify_manual_payment_rejected', 'order', p_order_id::TEXT, 'Rejected TrxID ' || COALESCE(v_ord.payment_trx_id, '-') || ' ' || COALESCE(p_note, ''));

    RETURN jsonb_build_object('ok', true, 'order_id', p_order_id, 'status', 'cancelled', 'payment_status', 'unpaid');
  END IF;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

-- 9. Order Refund RPC
CREATE OR REPLACE FUNCTION public.record_order_refund(
  p_order_id UUID,
  p_amount_bdt NUMERIC,
  p_reason TEXT,
  p_channel TEXT,
  p_refund_trx_id TEXT DEFAULT NULL,
  p_restock BOOLEAN DEFAULT FALSE,
  p_actor_id UUID DEFAULT NULL
)
RETURNS JSONB AS $$
DECLARE
  v_ord RECORD;
  v_refund_id UUID;
  v_item RECORD;
  v_next_stock INTEGER;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Only admin staff can record refunds.';
  END IF;

  SELECT * INTO v_ord
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order not found: %', p_order_id;
  END IF;

  INSERT INTO public.order_refunds (
    order_id, amount_bdt, reason, channel, refund_trx_id, restocked, processed_by
  ) VALUES (
    p_order_id, p_amount_bdt, p_reason, lower(p_channel), NULLIF(btrim(COALESCE(p_refund_trx_id, '')), ''),
    COALESCE(p_restock, FALSE), COALESCE(p_actor_id, auth.uid())
  )
  RETURNING id INTO v_refund_id;

  UPDATE public.orders
  SET payment_status = 'refunded',
      status = CASE WHEN COALESCE(p_restock, FALSE) THEN 'returned' ELSE status END
  WHERE id = p_order_id;

  INSERT INTO public.financial_ledger (entry_type, direction, amount_bdt, order_id, reference, notes)
  VALUES ('revenue', 'out', p_amount_bdt, p_order_id, COALESCE(p_refund_trx_id, v_refund_id::TEXT), 'Refund: ' || p_reason);

  IF COALESCE(p_restock, FALSE) THEN
    FOR v_item IN SELECT product_id, quantity FROM public.order_items WHERE order_id = p_order_id
    LOOP
      UPDATE public.products
      SET stock = COALESCE(stock, 0) + v_item.quantity
      WHERE id = v_item.product_id
      RETURNING stock INTO v_next_stock;

      INSERT INTO public.stock_movements (
        product_id, delta, balance_after, movement_type, reference_id, notes, actor_id
      ) VALUES (
        v_item.product_id, v_item.quantity, COALESCE(v_next_stock, v_item.quantity),
        'return_rto', p_order_id::TEXT, 'Restocked on refund ' || v_refund_id::TEXT, COALESCE(p_actor_id, auth.uid())
      );
    END LOOP;
  END IF;

  INSERT INTO public.audit_logs (admin_id, action, entity, entity_id, detail)
  VALUES (COALESCE(p_actor_id, auth.uid()), 'record_order_refund', 'order', p_order_id::TEXT, 'Refund BDT ' || p_amount_bdt || ' via ' || p_channel || ' (' || p_reason || ')');

  RETURN jsonb_build_object('ok', true, 'refund_id', v_refund_id, 'order_id', p_order_id, 'payment_status', 'refunded');
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;
