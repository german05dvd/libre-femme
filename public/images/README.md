# Recursos visuales de LIBRE FEMME

La implementación editorial utiliza estos archivos en esta carpeta:

- `hero-escritorio.webp`: fotografía panorámica 16:9 para escritorio.
- `hero-movil.webp`: composición vertical 4:5 para móvil.
- `editorial.webp`: fotografía editorial para el posthero.
- `hummingbird.png`: colibrí recortado con transparencia real (PNG mantiene el canal alfa).
- `flower.webp`: ilustración botánica principal con transparencia.
- `flower2.webp`: segunda rama floral con transparencia.

Las rutas ya están conectadas desde `src/App.tsx` y `src/editorial.css`. Las fotografías de campaña y flores son WebP; el colibrí se conserva temporalmente en PNG para no perder transparencia. Puede convertirse a WebP lossless/alpha en la optimización final.

No sustituir las fotografías reales del catálogo: los productos siguen cargándose desde Supabase.
