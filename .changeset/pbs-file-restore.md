---
"@bldg-7/proxmox-mcp": minor
---

Browse PBS backups and read small text files from them; remove the broken `upload` action

- `proxmox_file_restore` `list` now works with PBS: pass `filepath=/` for the root, then the opaque `filepath` values that a listing returns. It now requires `PROXMOX_ALLOW_ELEVATED=true`. `path` is kept as a deprecated alias.
- `proxmox_file_restore` `download` now returns the content of one UTF-8 text file, up to 64 KiB, in the tool response. It now requires `PROXMOX_ALLOW_ELEVATED=true`. Binary files, directories and larger files are refused; get those from the Proxmox web UI. Nothing is written to the disk of the MCP server. Before, `download` tried to parse the file as JSON and failed.
- `proxmox_storage_content` `upload` is removed. It sent only the file name and never the file content, so it never worked. Use `download_url` to let the node fetch an ISO or template from a URL, or upload a local file in the Proxmox web UI.
