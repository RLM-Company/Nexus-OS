# Presentations 2.0 — P01 storage foundation

Image-first presentations complement the existing editable PPTX workflow. Each rendered
slide is an independent immutable binary, not a base64 field in the legacy deck JSON.

P01a adds migration 0101 and an internal owner-scoped render store. A render binds to
a saved deck version and a slide ID. Late outputs for a changed deck are refused;
duplicate bytes for the same slide and source revision return the existing ID.
Reads verify byte length and SHA-256. Deck deletion cascades to renders; account export
enumerates metadata and provides original binaries through the existing privacy route.
The privacy fence blocks even duplicate writes.

Provisional safety bounds: 8 MiB per render, 4096 per dimension, 8 million pixels,
256 MiB and 2000 render records per owner. These are storage guards, not pricing plans.
The store accepts already-normalized trusted PNG/JPEG output; header inspection is not
a complete image decoder. Before public admission, validate/decode provider or uploaded
bytes in the render pipeline. No remote URL fetch, paid inference or public upload
endpoint is introduced here.

P01b still needs a versioned image-first project manifest (source text/reference IDs,
design intent, ordered slides, selected render IDs and state), reference ownership and
revision rules, and a durable generation job binding. Legacy JSON/PPTX remains unchanged.
P02–P12 follow the agreed roadmap: content intake, references, art direction, slide planning,
image generation, visual critic, full-bleed PPTX, editor, Koswork/STARS, cost and acceptance.
Native 16:9 provider support must be proved; normalize/crop with explicit safe areas when
unavailable. Never stretch a mismatched image or silently claim editable text in a raster slide.
