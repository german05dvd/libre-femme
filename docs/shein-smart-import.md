# Importador inteligente SHEIN

## Flujo actual

1. En Administración → Entradas, elige **Importar Excel SHEIN**.
2. Sube el archivo `.xlsx` exportado por Share-A-Cart.
3. El lector local encuentra la cabecera aunque Share-A-Cart añada filas de metadatos antes de la tabla.
4. Se extraen ID SHEIN, título original, cantidad, importe, moneda, SKU Data, atributos, talla y URL. En este Excel el texto visible de Link apunta a la ficha SHEIN (`/sac-p-<id>.html`); el hipervínculo real de Excel redirige a través de Share-A-Cart (`/uv/<cart>/<URL codificada>`). El importador conserva la URL SHEIN visible como referencia canónica y no necesita automatizar el redirect.
5. Los precios en USD importados se multiplican por 1.08 y se redondean a centavos. Los costes introducidos manualmente en la recepción no se transforman. Las monedas distintas de USD quedan bloqueadas para importación.
6. Se consultan las tablas de identidad de proveedor para recuperar asociaciones SHEIN ↔ LIBRE anteriores.
7. Se pueden corregir cantidades y seleccionar manualmente la variante LIBRE correspondiente.
8. Los productos sin correspondencia pueden convertirse en borradores LIBRE: se generan variantes con SKU propio, precio de venta 0, peso pendiente y estado draft. Si el Excel no identifica un atributo como color/talla, se marca como «Pendiente SHEIN» en lugar de inventarlo.
9. Al guardar, se persiste la identidad del producto y la variante en Supabase. Las líneas USD se añaden al borrador de recepción, sin tocar existencias hasta registrar la entrada.

## Configuración Gemini

La normalización IA se ejecuta en una Supabase Edge Function protegida por JWT y autorización de administrador. La clave de Google nunca se incluye en el navegador.

1. Crea una API key en Google AI Studio: https://aistudio.google.com/apikey
2. En Supabase → Edge Functions → Secrets, configura:
   - `GEMINI_API_KEY`: clave privada de Google AI Studio.
   - `GEMINI_MODEL`: opcional; por defecto `gemini-3.8-flash`.
3. Despliega la función `shein-catalog-enrich` incluida en `supabase/functions`.

El acceso gratuito a Gemini depende del modelo, región, disponibilidad y límites de uso de Google; no es una garantía de uso ilimitado. Revisa el panel de cuotas y las condiciones actuales de AI Studio. Si no hay clave, la lectura, asociación y entrada manual siguen disponibles; solo se desactiva el enriquecimiento IA.

## Identidad y seguridad

- `supplier_product_sources` conserva el ID y título originales SHEIN y enlaza el producto de LIBRE.
- `supplier_variant_sources` conserva SKU original, talla, datos de atributos y una huella de variante. La huella prioriza los IDs de atributos de SHEIN; cuando no existen, combina SKU y talla.
- Las tablas tienen RLS y políticas de administración. Los RPC de asociación verifican `public.is_admin()`.
- Los títulos SHEIN se tratan como datos no confiables en el prompt de Gemini.
- La IA solo sugiere nombre, categoría y atributos explícitos. La interfaz permite revisar/editar los nombres y categorías antes de crear productos draft; no publica productos ni registra inventario automáticamente.
- Cantidad, peso, precio de venta y fotografías deben revisarse en el flujo de recepción.
- Los borradores nuevos se crean sin precio de venta ni peso real (precio 0, peso NULL), quedan ocultos y no se pueden recibir hasta completar peso, precio de venta y fotos por SKU. Al registrar la entrada, el precio de venta y el peso revisados se guardan también en la variante dentro de la misma transacción. Las asociaciones SHEIN quedan guardadas para siguientes carritos.
