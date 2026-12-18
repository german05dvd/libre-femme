# Nuevo catálogo administrativo — Fase 2

## Objetivo

Construir un módulo de catálogo nuevo, independiente de la interfaz administrativa heredada. El módulo coexistirá con la tienda pública actual y utilizará el catálogo de Supabase como fuente de publicación. Esta fase no aplica cambios a Supabase ni modifica datos de producción.

## Reglas de negocio confirmadas

- Moneda única: USD.
- Cada modelo/producto distinto conserva su propio registro, aunque sea similar a otro.
- Cada combinación vendible de atributos (por ejemplo, color y talla) es una variante con SKU único e inventario propio.
- SKU generado en servidor, secuencial con formato `LF-000001`, único, permanente e inmutable; no codifica atributos.
- Precio de venta pertenece a la variante.
- El coste histórico no pertenece al catálogo: se conserva en las entradas/capas FIFO.
- Fotografías en tres niveles: generales del producto, compartidas por color y específicas de una variante/SKU.
- Productos nuevos se crean como borrador y solo aparecen en la tienda al publicarse.
- Duplicar producto/variantes debe crear nuevos IDs y nuevos SKU; nunca copiar identificadores.
- Matriz color × talla para generar combinaciones de variantes, con revisión antes de guardar.

## Arquitectura de la experiencia

1. **Listado**: búsqueda por nombre, categoría, estado y SKU; vista visual con portada, cantidad de variantes y estado.
2. **Editor de producto**: nombre, categoría, descripción y estado de publicación.
3. **Matriz de variantes**: definir colores y tallas, previsualizar combinaciones, activar/desactivar celdas y establecer precio por variante. SKU se muestra después de ser asignado por el servidor.
4. **Galería**: cargar varias imágenes generales, por color o por SKU; ordenar, previsualizar y eliminar con confirmación.
5. **Duplicación**: copiar atributos y precios como punto de partida, dejando SKU/IDs nuevos y producto en borrador.
6. **Publicación**: validación previa; requiere al menos una variante activa con precio válido. No modifica stock.

## Contrato de datos propuesto

- `products`: identidad y contenido del producto; slug único interno, sin exigir que el nombre sea único.
- `product_variants`: combinación vendible, precio, SKU y estado.
- `product_images`: referencia al archivo en Storage, producto, posición y alcance (general/color/variante).
- Storage bucket existente `product-images`: lectura pública de imágenes publicadas y escritura/eliminación solo para administradores.
- Operaciones de creación/duplicación y guardado de matriz deben ser transaccionales en PostgreSQL (RPC), evitando productos sin variantes o matrices parcialmente guardadas.
- Las funciones privilegiadas deben validar administrador en servidor y fijar `search_path`; no confiar en validaciones del navegador.

## Hallazgos que condicionan la implementación

1. La migración inicial define `products.slug` como único, `product_variants.sku` como único y cada variante requiere SKU; no define generación automática de SKU.
2. La migración de imágenes inicial solo contempla `product_id`; la migración posterior añade `color_hex` y vistas públicas por color.
3. La exportación de columnas del Supabase real incluye además `product_images.variant_id`, pero esa columna no aparece en las migraciones versionadas consultadas. Hay una diferencia entre el esquema real compartido y el esquema que se puede reconstruir desde Git. No dependeremos de esa columna hasta reconciliarla mediante una migración explícita y segura.
4. La tienda pública consume vistas `public_catalog_*`; las vistas y sus columnas deben seguir compatibles para no afectar el storefront.
5. La interfaz administrativa heredada solicita SKU manual y guarda producto/variante en operaciones separadas. No se reutilizará como base visual ni como flujo de escritura del catálogo nuevo.

## Secuencia de implementación

- 2.1: definir migración aditiva y RPCs (SKU, crear/duplicar producto, guardar matriz, alcance de imágenes).
- 2.2: construir interfaz nueva y servicios tipados, sin activar todavía el flujo legacy.
- 2.3: pruebas SQL y de integración en Supabase temporal: unicidad/concurrencia SKU, atomicidad, RLS, publicación y compatibilidad de vistas públicas.
- 2.4: revisión de diferencias entre migraciones y Supabase real antes de aplicar cualquier migración remota.
- 2.5: habilitar el módulo nuevo de forma controlada tras pruebas y aprobación.

## Límites de seguridad y despliegue

- No borrar ni reconstruir tablas existentes.
- No sobrescribir costes, movimientos, ventas ni historial.
- No aplicar migraciones al proyecto Supabase de producción en esta fase de trabajo.
- No cambiar el storefront ni sus contratos públicos sin pruebas de compatibilidad.
- Todo el trabajo se mantiene en la rama `feature/admin-catalog-v2` para revisión antes de integrar.

## Mantenimiento de variantes implementado en Fase 2

- Color, tono, talla y precio de venta se editan por SKU mediante `update_catalog_variant`; el SKU y el producto propietario no son modificables desde esta operación. La operación bloquea combinaciones duplicadas. Las variantes pueden activarse o desactivarse, pero no se borran físicamente.
- Las nuevas combinaciones se agregan mediante `add_catalog_variant`, que valida el producto, precio y combinación color/talla, serializa altas concurrentes por producto y deja que el trigger asigne el SKU.
- La matriz inicial también rechaza combinaciones color/talla duplicadas y limita una creación a 500 variantes.
- No existe borrado físico de variantes en el panel. Cuando una variante deja de venderse, se desactiva; esto preserva referencias históricas de inventario.
- La eliminación de fotos primero elimina el registro de catálogo y después el objeto de Storage. Si falla la limpieza de Storage, el panel informa que queda un archivo huérfano para limpieza posterior.
- Los RPCs de mantenimiento exigen `public.is_admin()` y se conceden solo al rol autenticado; RLS sigue siendo una condición adicional para operaciones directas de tabla y Storage.
