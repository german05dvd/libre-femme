# Fase 7 — Integración, experiencia administrativa y estabilización

## Propósito
Entregar una experiencia administrativa coherente, segura y mantenible que integre catálogo, entradas, ventas/inventario, finanzas y flujo de caja sin romper la tienda pública ni el administrador legacy durante la transición.

Este documento conserva la matriz de aceptación y registra el trabajo real incorporado en la rama `feature/admin-integration-ux-v1`. La fase sigue en curso; el checklist no se considera satisfecho hasta que CI, regresión y preview se verifiquen.

## Principios de producto
- Una sola navegación administrativa persistente y consistente en todas las rutas nuevas.
- Jerarquía clara: contexto de sección, tarea principal, filtros, resultados y acciones secundarias.
- El lenguaje de interfaz debe describir el efecto real de cada acción, especialmente cuando sea irreversible.
- No ocultar errores, permisos insuficientes, datos incompletos o resultados parciales.
- Formularios con validación junto al campo y resumen de errores; no depender solo de alertas del navegador.
- Tablas accesibles, adaptables, con encabezados claros, estados vacíos, carga, error, orden y búsqueda coherentes.
- Responsive real para móvil, tablet y escritorio; evitar desbordamientos horizontales no intencionales.
- Mantener identidad visual sobria de LIBRE femme, contraste legible y consistencia tipográfica.

## Sistema de interfaz
### Navegación
- Crear un componente/layout administrativo compartido con marca, navegación primaria, ubicación actual, usuario/sesión y salida.
- Rutas y etiquetas uniformes: Catálogo, Entradas, Ventas e inventario, Finanzas, Caja y flujo de caja.
- Estado activo perceptible y accesible; navegación por teclado; enlaces con destinos correctos.
- En móvil, navegación plegable con foco controlado y sin tapar el contenido.
- Enlaces cruzados contextuales entre entidades (producto, SKU, pedido, compra, movimiento y pago) sin duplicar pantallas.

### Componentes y patrones
- Botones: primario para acción principal, secundario para alternativa, peligro para acciones destructivas/reversibles; estados disabled/loading y prevención de doble envío.
- Confirmaciones: diálogos descriptivos para confirmar venta, devolución, reverso, pago o ajuste; indicar consecuencias y datos clave.
- Feedback: estados de éxito/error/advertencia consistentes, persistentes lo suficiente y anunciados mediante aria-live.
- Formularios: etiquetas visibles, ayuda contextual, formato USD uniforme, validación de importes/fechas, prevención de doble submit.
- Tablas: sticky header cuando convenga, columnas con prioridad, importes alineados, números tabulares, filas legibles y detalle móvil alternativo.
- Estados: skeleton/cargando, vacío accionable, error recuperable, permiso denegado y datos parciales diferenciados.
- Fechas e importes: zona horaria explícita en presentación, USD en formato uniforme, sin float en lógica de negocio.
- Alertas: diferenciar informativo, advertencia y error; no usar color como único canal.
- Accesibilidad: WCAG 2.2 AA como objetivo, foco visible, labels, nombres accesibles, contraste, teclado y estructura semántica.

## Integración funcional
- Unificar convenciones de autenticación y autorización: sesión, carga, perfil admin, denegación y cierre.
- Revisar todos los accesos directos a tablas/RPC; RLS y permisos server-side son autoridad.
- Revisar contratos TypeScript frente a columnas y RPC reales.
- Unificar tratamiento de errores Supabase, cancelación de solicitudes obsoletas y estados loading.
- Asegurar que una acción completada refresca los módulos dependientes sin recargar toda la aplicación.
- Navegación contextual entre SKU, compras, movimientos, ventas, devoluciones, cobros y gastos.
- Mantener separación entre venta confirmada, cobro, devolución de inventario y reembolso monetario.
- Mantener coste FIFO histórico inmutable; los reportes financieros no reescriben movimientos fuente.
- No introducir una segunda fuente de verdad para stock, coste, pagos o caja.

## Matriz de regresión
### Catálogo
- Crear/editar producto y variantes; matriz color/talla; SKU server-side inmutable.
- Galería por producto/color/variante; carga y fallos de Storage.
- Productos parecidos separados; slug y estado consistentes.
- Tienda pública conserva catálogo y navegación.

### Entradas
- Borrador, edición, recepción y reintento idempotente.
- Gastos de adquisición y asignación; coste landed por SKU.
- Importación CSV/XLSX y ZIP: preview, errores por fila, duplicados y nombres de foto.
- Recepción genera stock y capas FIFO exactamente una vez.

### Ventas e inventario
- Pedido borrador/pendiente/confirmado/cancelado.
- Confirmación idempotente y descuento de stock único.
- Stock insuficiente no deja estado ni libro parcialmente modificado.
- Devolución parcial/total, exceso y coste histórico FIFO.
- Ajustes de entrada/salida, motivo obligatorio e idempotencia.

### Finanzas
- Rango de fechas y límites inclusivos correctos.
- Ventas brutas, devoluciones, ventas netas, coste FIFO, margen bruto.
- Compras recibidas con gastos asignados y coste landed.
- Inventario actual fuera de la semántica del filtro temporal.
- Permisos admin y precisión de agregados frente a consultas de detalle.
- Límites/paginación no deben inducir a pensar que una lista de 500 filas es el total.

### Caja y flujo de caja
- Cobros parciales/múltiples y saldo pendiente.
- Reembolsos ligados a cobros, no inferidos de devolución de stock.
- Gastos devengados y pagos parciales separados.
- Transferencias balanceadas, saldos derivados y conciliación.
- Reversos auditables, idempotencia y límites concurrentes.

### Regresión transversal
- Login, sesión expirada, usuario no admin, logout y navegación directa por URL.
- Sin errores de consola ni requests duplicadas relevantes.
- Sin links rotos, botones sin acción, textos truncados ni scroll inesperado.
- Desktop, tablet y móvil; teclado y lector de pantalla.
- Tienda pública, SEO, carrito y flujo WhatsApp sin regresiones.

## Rendimiento y fiabilidad
- Consultas con límites y paginación explícita; evitar N+1.
- Índices justificados por filtros reales; revisar planes en entorno de prueba.
- Carga paralela solo cuando sea independiente; manejo de errores parciales.
- Evitar recalcular informes completos por cada cambio de pestaña.
- Reintentos solo para operaciones idempotentes.
- No ocultar errores de escritura; mensajes traducidos y detalle técnico solo donde proceda.
- Exportaciones deben reflejar filtros aplicados y declarar fecha de generación.

## Seguridad y datos
- Revisar RLS para todas las tablas nuevas y existentes utilizadas por módulos admin.
- RPC SECURITY DEFINER con search_path restringido, permisos mínimos y validación de rol.
- Nunca exponer service-role ni secretos en cliente.
- Pruebas de acceso anon/authenticated/admin.
- No borrar ni reconstruir historial; correcciones con movimientos compensatorios.
- Verificación puntual de esquema remoto y backups antes de cualquier rollout, con autorización expresa.

## Trabajo implementado en esta rama
- Componente `src/AdminNavigation.tsx` compartido por Catálogo, Entradas, Ventas e inventario, Finanzas y Caja.
- Navegación con rutas directas, sección activa mediante `aria-current`, nombre de usuario cuando está disponible, acción de salida y adaptación responsive.
- La ruta `/admin/cashflow-v1` queda integrada en el enrutador de la aplicación.
- Se mantienen los flujos de login de cada módulo; la navegación compartida se muestra en los espacios autenticados.

## Pendiente de verificación o implementación
- Consolidar componentes comunes de feedback, validación, tablas y estados de carga; actualmente algunos módulos conservan sus patrones visuales anteriores.
- Unificar la autorización de sesión en un guard compartido, además de las comprobaciones server-side/RLS existentes.
- Completar pruebas de componentes/E2E y revisar teclado, lector de pantalla, foco móvil y contraste en pantallas reales.
- Revisar enlaces contextuales entre SKU, compras, pedidos, devoluciones, cobros y gastos.
- Ejecutar regresión completa sobre un único commit que incluya fases 2–6.

## Entregables de la fase
1. Layout/navegación admin compartidos.
2. Tokens y componentes de UI reutilizables.
3. Refactor de las rutas administrativas para adoptar los patrones comunes.
4. Integración entre flujos y enlaces contextuales.
5. Pruebas unitarias/componentes y E2E de rutas críticas.
6. Auditoría de accesibilidad y responsive.
7. Informe de regresión, limitaciones conocidas y checklist de rollout.

## Criterios de cierre
- Todas las fases 2–6 pasan CI sobre el mismo commit integrado.
- Migraciones aplican desde una base local limpia; pgTAP completo.
- Lint, TypeScript/build, pruebas de componentes y E2E pasan.
- Rutas administrativas protegidas y RLS verificado.
- La tienda pública mantiene su comportamiento.
- No quedan errores críticos/altos conocidos de seguridad, datos o flujos financieros.
- UI revisada en móvil/tablet/escritorio; navegación, tablas, formularios y feedback coherentes.
- Preview desplegado y smoke tests completados.
- No se mergea ni aplica migración remota hasta revisión final del usuario.
