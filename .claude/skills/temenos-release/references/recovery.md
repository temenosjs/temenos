# Fixing a bad release

Prefer moving forward over removing versions. Always explain options to the user and let them choose.

| Problem | Fix |
|---|---|
| Bug in the release | Publish a patch (`x.y.z+1`) with a changeset explaining the fix |
| Wrong dist-tag (e.g. prerelease published as `latest`) | `npm dist-tag add temenos@<good> latest` (user approval) |
| Broken version people shouldn't install | `npm deprecate temenos@<version> "Broken: use <good>"` (user approval), then publish a fix |
| Secret or private file accidentally published | Rotate the secret immediately (user), then ask about unpublishing within npm's policy window; deprecate otherwise |
| Plugin released without matching core | Publish the matching core/plugin versions; tighten peer ranges |

Never unpublish without the user's explicit decision; check npm's current unpublish policy first.
After any fix, run the "After publishing" checks again.
