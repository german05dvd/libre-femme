# Fase 5 — Finanzas y analítica

## Objetivo
Ofrecer un panel financiero administrativo que consolide compras recibidas, ventas confirmadas, devoluciones, coste FIFO e inventario actual sin duplicar ni reescribir la fuente de verdad.

## Alcance de esta fase
- Resumen por periodo: ventas brutas, devoluciones, ventas netas, coste de ventas neto, margen bruto, compras recibidas y valor actual del inventario.
- Series y listados por fecha para ventas y compras; detalle por pedido/compra y trazabilidad a sus registros fuente.
- Inventario valorizado al coste medio vigente, separado del coste histórico FIFO usado para el margen.
- Filtros por periodo y búsqueda; moneda USD.
- Vistas SQL de solo lectura protegidas por `public.is_admin()`. La UI no realiza cálculos financieros autoritativos ni escribe movimientos.

## Definiciones contables/operativas
- Venta bruta: suma de `order_items.line_total_usd` para pedidos confirmados en el periodo.
- Devoluciones: unidades registradas en `inventory_return_items` multiplicadas por el precio snapshot de la línea original.
- Venta neta: venta bruta menos devoluciones.
- Coste de ventas: coste FIFO real de las asignaciones de salida menos el coste histórico de unidades devueltas.
- Margen bruto: venta neta menos coste de ventas neto. No equivale a beneficio neto.
- Compras recibidas: coste de compra convertido a USD más gastos de importación asignados, solo para compras recibidas.
- Valor del inventario: existencias actuales multiplicadas por coste medio actual. Es una valoración de saldo, no gasto del periodo.
- Los borradores, pedidos pendientes y cancelados no son ventas.
- No se calcula flujo de caja, cobros pendientes, beneficio neto ni gastos operativos: el esquema actual no contiene un libro de pagos ni un registro general de gastos. No se deben inferir cobros a partir de pedidos confirmados.

## Integridad y seguridad
- Las vistas de reporte solo exponen filas a administradores autenticados; sin acceso anon.
- Los datos históricos se agregan desde pedidos, compras, movimientos FIFO y devoluciones existentes.
- No se modifican las tablas de origen ni los movimientos inmutables.
- No se crean pagos, gastos operativos ni asientos ficticios.
- Los informes usan límites de fecha explícitos y valores USD; filtros de UI no sustituyen a la autorización SQL.

## Criterios de aceptación
- Las ventas incluyen solo pedidos confirmados y reflejan devoluciones parciales/totales.
- El coste de ventas procede de asignaciones FIFO, nunca del coste actual del catálogo.
- Compras incluyen coste unitario convertido y gastos asignados una sola vez.
- El valor del inventario usa el saldo actual y coste medio; no se suma a compras del periodo.
- Totales del panel concuerdan con los registros fuente y no duplican por joins de uno-a-muchos.
- Un usuario no administrador y anon no pueden consultar vistas financieras.
- No se altera historial ni se aplica migración a Supabase remoto.

## Límites
La Fase 5 no incorpora conciliación bancaria, pagos, cuentas por cobrar, gastos operativos generales, impuestos ni estados financieros formales. Estos requieren un modelo y flujo transaccional separados, que se diseñarán antes de implementarlos.
