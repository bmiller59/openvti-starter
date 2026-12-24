# Vendored from the VTI repository: the OIDC provider lab's stand-in wallet and browser

Copied unchanged from `OpenVTC/verifiable-trust-infrastructure` at commit `e9d91767a2827b0f4a6131799aaafee7ca8a45be` (the lab and web files are byte-identical to those at 30c92508b, the merge of #3449; the commit between them only fixes a Cargo.toml)
(Apache-2.0, the same licence as this repository):

| Here | There |
|---|---|
| `lab/node/oob.mjs`, `lab/node/http.mjs`, `lab/node/dids.mjs` | `vti-oidc-provider/lab/node/` |
| `web/signin.js` | `vti-oidc-provider/web/signin.js` (the provider's own sign-in page script, which `oob.mjs` imports) |

Why a copy: a person who clones only this repository can then run the sign-in demo (`npm run demo:check`) with no VTI
checkout. The files are 700 lines of wallet protocol; do not edit them here. When the provider pin moves
(`pins.json` `vti.oidcProvider.ref`), copy the four files again from the new commit.

**This is a stand-in, not a phone.** It signs what the specification says a wallet signs, as a scripted `did:key` person.
The browser is the provider's real page script run under Node with a cookie jar. Nothing about a real wallet app, a real
browser, a QR scan or TLS is exercised.
