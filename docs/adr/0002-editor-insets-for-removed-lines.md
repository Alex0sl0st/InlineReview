# Experimental editorInsets for removed lines

Removed lines are shown in the normal file through the proposed API `editorInsets`, because no way was found in the public API to draw separate lines that are not in the file. The decision depends on a prototype: the API is confirmed to be present in the Cursor 3.36.17 build, but not yet that it works.

## Considered Options

- **Temporarily insert the removed lines into the file**: rejected, because auto save could write them to disk.
- **A separate diff tab**: rejected as the main option, because the goal is to review inside the normal file.

## Consequences

- `enable-proposed-api` has to be allowed in `argv.json`; a Cursor update may break the display.
- Publishing in the Marketplace is not possible with this API.
- Fallback: the removed code in a hover and in a separate diff.
