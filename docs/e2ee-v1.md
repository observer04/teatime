# TeaTime E2EE v1

TeaTime E2EE v1 is the first deployable end-to-end encryption layer for direct messages. It encrypts direct-message text, attachment captions, filenames, media keys, and attachment bytes before they leave the sender's browser. The Go backend routes and stores opaque `TT1.` envelopes and encrypted blobs.

## Protocol envelope

Each browser installation creates two non-extractable P-256 key pairs with Web Crypto:

- ECDH device key for receiving wrapped message keys
- ECDSA device key for authenticating envelopes

Only public JWKs and a server-verified SHA-256 fingerprint are registered. Each account is limited to eight active devices so encrypted fanout stays within TeaTime's bounded message envelope. Private keys are stored as non-extractable `CryptoKey` objects in IndexedDB.

For every direct message, the sender:

1. Generates a fresh ephemeral P-256 ECDH key pair.
2. Generates a random 256-bit AES content key.
3. Encrypts the message payload with AES-256-GCM.
4. Derives an HKDF-SHA-256 wrapping key for each active sender and recipient device.
5. Wraps the content key separately for each device with AES-256-GCM.
6. Signs the canonical envelope with the sender device's ECDSA key.
7. Sends the base64url-encoded envelope using the `TT1.` protocol prefix.

The database migration rejects new plaintext direct-message rows. Existing plaintext history remains readable for migration compatibility. Group messages remain on the existing path until group sender keys are implemented.

## Encrypted media

Images, documents, audio, video, and voice notes receive a fresh random AES-256-GCM key in the browser. R2 stores only ciphertext under a randomized `.ttenc` filename. The original filename, MIME type, plaintext size, key, and IV are included inside the encrypted message payload.

The storage service still observes ciphertext size, upload timing, conversation object path, and the upload content type. E2EE does not hide traffic metadata.

## Device trust and revocation

TeaTime remembers the first fingerprint observed for each sender device. A later key change for the same device ID is rejected. Users can inspect their linked devices and revoke another device from Settings. Revoked devices are excluded from future encrypted fanout; messages created after the recorded revocation time are rejected by recipients.

Fingerprint display is available from the direct-message header. This release uses trust on first use. QR-code verification and a transparency log are not yet present.

## Security properties

TeaTime E2EE v1 protects message and attachment content against:

- database snapshots
- object-storage disclosure
- passive network observers beyond TLS
- an honest-but-curious application backend
- ciphertext modification and sender-key substitution after first use

It does **not** yet provide Signal-grade forward secrecy or post-compromise security. A later compromise of a recipient's static ECDH private key could decrypt historical envelopes retained by an attacker. Replacing this v1 envelope with a reviewed X3DH/PQXDH and Double Ratchet implementation is the next protocol-hardening milestone.

This release also does not provide:

- group-message E2EE
- cryptographic call identity binding or SFrame group-call E2EE
- encrypted backups or cross-device history recovery
- QR safety-number verification
- key transparency
- protection from malicious JavaScript delivered by a compromised web origin

The implementation intentionally exposes these boundaries in the UI and documentation rather than labeling transport encryption as end-to-end encryption.
