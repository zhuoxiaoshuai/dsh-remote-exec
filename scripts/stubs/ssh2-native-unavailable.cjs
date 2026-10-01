'use strict'
// Intentional stub for ssh2's OPTIONAL native accelerators:
//   - 'cpu-features'                        (require'd in lib/protocol/constants.js)
//   - './crypto/build/Release/sshcrypto.node' (require'd in lib/protocol/crypto.js)
// Both requires sit inside `try {} catch {}` in ssh2's own code. Loading this
// module always throws, which is EXACTLY the semantics of a machine without
// the native binding: ssh2 keeps running on its complete pure-JS crypto path
// (`bindingAvailable` stays false). We deliberately never ship a real binary.
throw new Error(
  'ssh2 native accelerator unavailable (intentional stub) — using pure-JS fallback'
)
