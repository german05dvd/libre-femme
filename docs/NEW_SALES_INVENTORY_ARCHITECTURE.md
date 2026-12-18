# Fase 4 — Ventas e inventario

## Objetivo
Construir un espacio administrativo nuevo para registrar ventas, confirmar salidas, controlar existencias y corregir errores mediante movimientos compensatorios. La tienda pública y el administrador legacy permanecen disponibles.

## Modelo operativo
- Un pedido se crea como borrador y conserva snapshots de SKU, nombre, variante y precio.
- Pasar a pendiente no mueve inventario.
- Confirmar usa `public.confirm_order(uuid)`, que bloquea el pedido, valida stock y crea movimientos de salida en una transacción. La restricción única sobre `source_order_item_id` impide duplicar una salida.
- Los pedidos confirmados y cancelados son inmutables. Una venta confirmada no se elimina ni se edita.
- Una devolución se registra en `inventory_returns` / `inventory_return_items` y crea un movimiento `adjustment_in` compensatorio. Se conserva el movimiento de venta original y se usa el coste histórico asignado por FIFO como coste de la mercancía devuelta.
- Las devoluciones bloquean la fila del pedido y cada línea, verifican el total previamente devuelto y no permiten devolver más unidades que las vendidas.
- Los ajustes de inventario usan `record_inventory_adjustment`; cada solicitud tiene UUID idempotente y huella de datos implícita en la comparación de campos. Las salidas usan coste medio vigente y consumen capas FIFO; las entradas crean capas con el coste indicado.
- El libro `inventory_movements` sigue siendo inmutable. El stock disponible y las capas FIFO continúan derivándose de triggers existentes.

## UI
Ruta nueva: `/admin/sales-inventory-v1`.
- Ventas: borradores, líneas por variante, snapshots de precio, pendiente, confirmación y cancelación antes de confirmar.
- Devoluciones parciales/totales con cantidades por línea.
- Inventario: stock por SKU, coste medio, valor al coste medio, precio de catálogo, búsqueda e historial reciente.
- Ajustes de entrada/salida con motivo obligatorio.

## Integridad y seguridad
- RPC nuevas con `SECURITY DEFINER`, `search_path = ''` y verificación `public.is_admin()`.
- Tablas nuevas con RLS y lectura administrativa; escrituras a través de RPC.
- Devoluciones y ajustes se insertan dentro de una transacción con los movimientos que actualizan stock/FIFO.
- No se modifica ni elimina el historial de compras, ventas o movimientos.
- La UI nueva no reemplaza `/admin` ni cambia el contrato de la tienda pública.

## Pendiente de validación
- Ejecutar CI completo (lint, build, migraciones y pgTAP).
- Añadir/ejecutar pruebas de integración para stock insuficiente, doble confirmación, devolución parcial, exceso de devolución, coste FIFO y ajuste idempotente.
- Probar flujo completo en navegador con un entorno Supabase desechable.
- Revisar RLS, permisos de Storage y drift de Supabase real antes de cualquier rollout.
- No aplicar migraciones remotas, desplegar ni fusionar sin autorización explícita.
