# Materials (extraction, web reading, attachments and origins)

**In plain words:** reads what a person brings — files, web pages, pasted links, conversation attachments and registered original files — into bounded text and references for the Host, the Assistant and plugins.

**Authoritative package description:** [`horizontal/materials/README.md`](../../horizontal/materials/README.md) (package name `@molis-ai/molis-work-service-materials`).

## Provides

- **Isolated file extraction (`extractMaterial`, `extractHomeMaterial`, `readWholeMaterial`, `readMaterialUploads`, `readMaterialHtml`)**: decodes plain text directly and parses HTML, PDF, Office (OOXML and legacy `.doc`/`.xls`/`.ppt`), OpenDocument/RTF/EPUB in worker threads with strict archive and memory bounds (`L5-01`, `L5-02`, `L5-16`), cancelled immediately on abort. Images and scanned PDFs delegate to the macOS Vision helper.
- **Public and local page reads (`readMaterialSource`, `readMaterialLocalPage`)**: fetches public pages hop-by-hop over pinned public addresses (`C-04`, `S-10`) and reads loopback pages while refusing any port served by the Host (`S-09`, `S-44`).
- **Stored attachments, original files and origins**: manages content-addressed conversation attachments (`attachments`, `conversation-attachments/blobs/`), registered original files (`plugin_original_files`, verified against path/inode without exposing host paths to plugins, `S-45`/`S-65`), per-project recent uses (`material_recent_uses`), and live origin resolution (`readMaterialOrigins`, `S-material-origins`).

## Does not own

The materials pane actions (`apps/local-host/src/system-materials-actions.ts`), route evidence (`material-entry.ts`), installed site readers (`material-site-readers.ts`), plugin file-handle acquisition (`plugin-material-handle.ts`), per-call plugin grants (`packages/plugin-runtime/src/materials-service.ts`), and the native helper (`apps/local-host/native/materials`).

## Current source and requirements

`horizontal/materials` + Host wiring in `apps/local-host/src/system-materials-actions.ts`. See [Call chains §11.5–11.6](../system/CALL-CHAINS.md#115-chain-e-materials-service-systemmaterials), [Network access](../platform/NETWORK.md), and [S-conversation-attachments](../system/security-invariants/S-conversation-attachments.md).
