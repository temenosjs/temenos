---
'temenos': minor
---

`storage.put(file, { folder, private, allow, maxSize })` now reads the file's real type from its bytes
(a PDF renamed to `.png` is refused with 415), enforces the size (413), and stores under a random key,
returning `{ key, size, contentType }`. With no storage plugin files go to the local disk and private
files are served by the app at `/_storage` through signed, expiring links. `storage.presignUpload`
returns a key and a URL for direct uploads. `StorageProvider.presignUpload` is now optional.
