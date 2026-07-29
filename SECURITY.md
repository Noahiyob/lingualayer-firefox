# Security

- Page/content communication uses a random per-tab channel.
- Message sources, origins, channels, types and sizes are validated.
- Caption URLs remain in the page context and are never persisted.
- There is no generic background fetch proxy.
- No DRM, EME, CDM, audio or video decryption is attempted.
- Uploaded subtitle files are limited to SRT/VTT and 10 MB.
