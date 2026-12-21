# Fase 6 — Cobros, pagos y flujo de caja

## Objetivo
Completar la trazabilidad financiera incorporando cobros reales de clientes, pagos y gastos operativos, saldos pendientes y movimientos de caja/banco. Esta fase complementa —no reemplaza— los reportes derivados de la Fase 5.

## Estado de implementación
La fase ya tiene implementación inicial en la rama `feature/admin-cashflow-v1`: migración `202612180006_cashflow_operations.sql`, RPC de cobros, reembolsos, gastos, pagos, transferencias y conciliación; vistas de consulta protegidas; interfaz `/admin/cashflow-v1`; y pruebas pgTAP en `202612180007_cashflow_operations.test.sql`. Sigue pendiente de CI y revisión de los casos de concurrencia/idempotencia antes de considerarla cerrada. No se ha aplicado a Supabase remoto.

## Alcance funcional propuesto

### 1. Cobros de clientes
- Registrar cobros reales vinculados a uno o varios pedidos confirmados.
- Permitir pagos parciales y varios pagos por pedido.
- Métodos configurables: efectivo, transferencia, tarjeta y otros medios identificados.
- Registrar fecha efectiva, importe USD, referencia externa, cuenta receptora y usuario responsable.
- Calcular saldo pendiente como total neto exigible menos cobros aplicados, sin inferir cobro desde el estado del pedido.
- Rechazar aplicaciones superiores al saldo pendiente salvo que exista un flujo explícito de anticipos/saldo a favor aprobado.

### 2. Reembolsos
- Registrar devoluciones de dinero como operaciones compensatorias independientes del retorno físico de mercancía.
- Vincular el reembolso al cobro original y al pedido correspondiente.
- Permitir reembolsos parciales; impedir exceder el importe cobrado disponible.
- No borrar ni editar cobros confirmados: correcciones mediante reversos auditables.

### 3. Gastos operativos
- Registrar gastos no inventariables (marketing, envíos de operación, software, comisiones, servicios, alquiler y otros).
- Guardar fecha de devengo y fecha de pago por separado.
- Distinguir gasto devengado de salida de caja.
- Categoría, proveedor opcional, descripción, importe USD, referencia/soporte y usuario.
- Los costes de importación asociados a compras siguen en el módulo de entradas y no se duplican como gasto operativo.

### 4. Cuentas y movimientos de caja
- Catálogo de cuentas/cajas: efectivo, banco y procesadores.
- Movimientos de entrada/salida generados por cobros, reembolsos y pagos de gastos.
- Transferencias entre cuentas con dos lados vinculados, sin alterar el total consolidado.
- Conciliación mediante estado y referencia bancaria; no conectar bancos ni importar extractos automáticamente en esta primera entrega.
- Saldo calculado desde movimientos confirmados; nunca editable directamente.

### 5. Informes
- Cobrado real por periodo y método.
- Cuentas por cobrar por pedido y antigüedad.
- Gastos devengados y pagados, separados.
- Flujo de caja por cuenta y consolidado.
- Margen bruto (Fase 5), gastos operativos y resultado operativo estimado, claramente diferenciados.
- Conciliación de cobros/reembolsos y movimientos de cuenta.

## Modelo de datos propuesto
Nombres orientativos sujetos a revisión de colisiones y convenciones del esquema:
- `financial_accounts`: cuentas de caja/banco/procesador, activas/inactivas.
- `customer_payments`: cabecera de cobro confirmada o reversada, importe, fecha, método, cuenta y referencia.
- `customer_payment_allocations`: distribución de cobros a pedidos; permite un cobro aplicado a varios pedidos.
- `customer_refunds`: reembolsos ligados al cobro original, con importe y motivo.
- `operating_expenses`: gasto devengado, categoría, proveedor, fecha, vencimiento y soporte.
- `expense_payments`: pagos parciales/totales de gastos ligados a una cuenta.
- `cash_movements`: libro inmutable de movimientos de cuenta, con origen tipado e idempotencia.
- `cash_reconciliations`: periodos y diferencias de conciliación con trazabilidad.

No se deben crear todas estas tablas sin antes validar si el esquema ya contiene entidades equivalentes.

## Reglas de integridad
- Importes en USD y numeric de precisión fija; no usar float para cálculos monetarios.
- Escrituras transaccionales mediante RPC; UUID de solicitud e idempotencia.
- Validar permisos admin en servidor y RLS; no confiar en controles del frontend.
- Unicidad de referencias idempotentes y bloqueo de filas al calcular saldos disponibles.
- Cobros, reembolsos, pagos y movimientos confirmados son append-only.
- Reversos compensatorios; prohibido borrar historial financiero.
- La suma de asignaciones no puede superar el cobro; el total reembolsado no puede superar el cobro disponible.
- Las transferencias crean débito y crédito enlazados y balanceados.
- No contabilizar una devolución de mercancía como reembolso monetario automáticamente.
- No convertir pedidos confirmados en cobros ni gastos de compra en gastos operativos.
- Los indicadores deben derivarse del libro de movimientos, no de contadores mantenidos por la UI.

## Dependencias y decisiones antes de implementar
1. Auditar el esquema actual completo para confirmar nombres, tipos, constraints, triggers, RLS y RPC existentes.
2. Definir si se permitirán anticipos de clientes y saldos a favor. Por defecto, fuera de alcance.
3. Definir el catálogo inicial de cuentas y quién puede crear/archivar cuentas.
4. Definir si un gasto puede aprobarse por una persona y pagarse por otra; primera versión propone un único rol admin con auditoría del actor.
5. Definir cómo se registrarán comisiones de pasarelas: gasto operativo asociado al cobro, sin reducir silenciosamente el importe cobrado.
6. Validar el tratamiento contable/fiscal local con asesoría contable antes de presentar estados financieros formales.

## Alcance implementado y limitaciones actuales
- Cuentas USD con saldo inicial y saldo calculado desde movimientos; no se permite editar el saldo directamente.
- Cobros parciales y múltiples cobros por pedido; reembolsos parciales ligados al cobro original.
- Gastos devengados y pagos parciales separados; pagos generan salidas del libro de caja.
- Transferencias con movimientos de débito/crédito enlazados; conciliaciones guardan saldo del extracto, saldo del libro y diferencia.
- Todas las escrituras financieras pasan por RPC `SECURITY DEFINER` con comprobación de administrador; tablas con RLS y sin permisos directos de escritura desde cliente.
- Los registros de pagos, reembolsos, gastos, pagos de gastos, movimientos y conciliaciones son append-only.
- No se han implementado todavía anticipos/saldos a favor, cobro único repartido entre varios pedidos, reversiones financieras genéricas ni conexión bancaria/importación de extractos.

## Criterios de aceptación
- Cobro parcial y múltiples cobros actualizan el saldo pendiente con exactitud.
- No se permite doble aplicación por reintento concurrente.
- Reembolsos no exceden cobros disponibles y no modifican la devolución de inventario.
- Gastos parciales distinguen devengo y pago.
- Movimientos de cuenta balancean transferencias y el saldo nunca se edita directamente.
- Reversos preservan el historial original.
- Un usuario no admin no puede leer ni escribir datos financieros.
- Tests pgTAP de permisos, idempotencia, concurrencia, límites monetarios, reversiones y agregados.
- Migraciones locales y build pasan; no se aplica migración remota sin autorización explícita.

## Fuera de alcance inicial
- Integración automática con bancos o pasarelas.
- Facturación fiscal, impuestos, nómina, contabilidad de partida doble formal y estados financieros certificados.
- Multi-moneda en los cobros y gastos operativos; el registro financiero de esta fase se mantiene en USD.
- Automatización de cobros o cargos a clientes.
