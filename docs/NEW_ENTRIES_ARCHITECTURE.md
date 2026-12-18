# Entradas administrativas — arquitectura y criterios de aceptación (Fase 3)

## Objetivo

Crear un flujo de recepción de mercancía desde cero, pensado para registrar muchos productos y variantes en una sola operación. El catálogo nuevo es la fuente de identidad del producto y de cada SKU; las entradas son la fuente de cantidades, costes por lote y precio de venta aplicado al recibir.

## Modelo de operación

- Cada entrada corresponde a una compra/lote en USD.
- Cada variante/SKU aparece una sola vez por entrada.
- Cada línea guarda cantidad, coste unitario de compra y precio de venta elegido para ese lote.
- El precio de venta se precarga desde el catálogo al seleccionar el SKU. Si el usuario no lo cambia, se conserva; si lo cambia, el nuevo precio se aplica al SKU al confirmar la recepción.
- Los gastos adicionales se registran por separado y se distribuyen de forma determinista por valor de compra, peso o cantidad. Agencia usa valor; flete usa peso. Aduana y otros permiten el método elegido.
- El coste final unitario del lote es coste unitario de compra convertido a USD más gastos asignados a la línea divididos entre las unidades.
- El historial de costes y los movimientos no se sobrescriben. El consumo de mercancía vendida sigue FIFO.

## Flujo de trabajo

1. Seleccionar uno o varios productos desde un buscador persistente, con filtros por producto, SKU, color y talla.
2. Expandir un producto y seleccionar todas sus variantes, un color, una talla o SKUs individuales.
3. Añadir las variantes seleccionadas a una tabla editable de entrada.
4. Completar cantidad, coste unitario y precio de venta por SKU.
5. Añadir gastos asociados y elegir el criterio de distribución permitido.
6. Guardar el borrador en una operación de servidor transaccional.
7. Revisar resumen y validaciones; confirmar la recepción mediante RPC idempotente.
8. La recepción actualiza precio de venta vigente, distribuye gastos, crea movimientos de inventario y capas FIFO dentro de la misma transacción.

## Integridad y seguridad

- Los RPC verifican public.is_admin() en servidor, usan SECURITY DEFINER con search_path vacío y tienen ejecución revocada para public/anon.
- La creación del borrador usa entry_request_id y huella del payload para que los reintentos de red no creen entradas duplicadas.
- La recepción bloquea la fila de compra, valida estado y contenido, y si ya está recibida termina sin volver a sumar stock.
- Los triggers existentes siguen siendo responsables de distribución de gastos, movimientos inmutables, saldo de inventario y FIFO.
- Un error en precio, distribución, movimiento o FIFO revierte la transacción completa.
- Los borradores pueden editarse; las entradas recibidas/canceladas son inmutables. Las correcciones futuras se registrarán como movimientos inversos.
- No se modifica la tienda pública ni se reemplaza el módulo legacy durante la transición. Para compras creadas por la pantalla antigua, el trigger captura el precio vigente al recibirlas si la línea no trae snapshot; la pantalla nueva siempre envía el precio elegido.

## Criterios de aceptación

- Guardar un borrador con varias líneas y gastos deja todos los registros o ninguno.
- Un reintento idéntico con la misma clave devuelve la misma entrada y no duplica líneas.
- Reutilizar la clave con otro payload se rechaza.
- La recepción solo puede ocurrir una vez y no puede dejar precios actualizados sin stock ni stock sin FIFO.
- El stock final por SKU coincide con la suma de movimientos del libro.
- La suma de gastos asignados coincide exactamente con los gastos declarados, incluidos los residuos de redondeo.
- El coste unitario de cada capa FIFO incorpora su parte exacta de gastos.
- La recepción no altera costes de lotes anteriores.
- La interfaz muestra USD y permite corregir cantidades, coste y precio antes de recibir.

## Importación y fotografías

La interfaz de entrada debe admitir carga masiva mediante plantilla CSV/XLSX con validación previa y emparejamiento por SKU. Las fotografías se asocian por SKU y se procesan desde ZIP con nombres SKU.jpg, SKU__2.jpg, etc. La importación debe mostrar errores y vista previa antes de confirmar; nunca debe modificar inventario hasta que se confirme la entrada. La carga de imágenes a Storage es un paso separado y reintentable, con rutas únicas y reporte por archivo.

## Estado de rollout

Migración aditiva, validación en Supabase temporal/CI y pruebas de regresión obligatorias. No aplicar a Supabase remoto ni producción hasta revisar drift, Storage y políticas del proyecto real.
