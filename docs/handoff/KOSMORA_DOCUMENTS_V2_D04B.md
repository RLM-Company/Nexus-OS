# Documents V2 D04b — custom template storage and API

Adds owner/project-scoped immutable custom template revisions, bounded layout/style/section metadata, references bound to sealed same-project original hashes, and an opt-in API for listing, creating, revising and instantiating templates as editable document drafts. The user must specify layout/sections; references are metadata, not trusted model instructions or automatic visual style extraction. Existing documents retain template revision provenance. Privacy export and deletion include all custom revisions.

No frontend or visual reference analysis yet. PDF/DOCX reference originals use D03 upload routes; images are not supported as reference originals in this slice. No model calls. CI/format and UI remain pending. D03 acceptance fixes on the parent acceptance branch must be integrated before release.
