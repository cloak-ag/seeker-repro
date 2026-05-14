# Seeker Wallet — "Security verification failed" Reproduction

Minimal Expo app that reproduces the **"Security verification failed"** error
shown by the Seed Vault Wallet on Seeker when users try to sign a deposit
transaction in the [Cloak dApp](https://cloak.ag).

![Screenshot: "Security verification failed" dialog on Seeker](./docs/seeker-error.png)

> **Error message shown on device:**  
> "We encountered a server error while attempting to verify this transaction
> for potential security risks. Proceed only if you are absolutely certain
> it's safe. Please exercise caution."

---

## Background

**Cloak** (cloak.ag) is a privacy protocol on Solana that enables private
transfers and token swaps using **Groth16 zero-knowledge proofs** (ZK). The
core flow is:

```
User wallet → Cloak SDK (generates ZK proof) → Relay service → Shield Pool Program
```

The **Shield Pool Program** (`zh1eLd6rSphLejbFfJEneUwzHRfMKxgzrgkfwA6qRkW`)
is a custom Solana program that:

- Accepts a `Transact` instruction containing a 256-byte Groth16 proof + 264-byte
  public inputs
- Verifies the ZK proof on-chain
- Updates a Poseidon Merkle tree and records nullifiers to prevent double-spending

When the user taps **Deposit** in the Cloak mobile app, the wallet adapter calls
`wallet.signTransactions([tx])` (via Mobile Wallet Adapter v2). On Seeker, the
Seed Vault Wallet intercepts this call, sends the transaction to its **security
verification service** for simulation/analysis, the service fails on the unknown
ZK-proof program, and returns a server error — which the wallet renders as the
"Security verification failed" screen shown in the screenshot.

---

## The Transaction

The deposit transaction contains a single custom instruction:

| Field | Value |
|-------|-------|
| **Program** | `zh1eLd6rSphLejbFfJEneUwzHRfMKxgzrgkfwA6qRkW` (Cloak Shield Pool) |
| **Instruction data** | 521 bytes total: 1B discriminant (`0x00`) + 256B Groth16 proof + 264B public inputs |
| **Accounts** | payer (signer), pool state PDA, Merkle tree PDA, 2× nullifier PDAs, System Program |
| **Transaction type** | Legacy `Transaction` (or `VersionedTransaction` with ALT on subsequent deposits) |
| **Network** | Devnet (or Mainnet-beta for the real Cloak app) |

### Why it triggers the error

Seeker's security verification service tries to **simulate** the transaction
before showing the signing UI. Because the Shield Pool program is not a known
program (not System Program, SPL Token, etc.), and because its instruction data
contains opaque ZK proof bytes the service cannot parse, simulation either:

1. Fails with a simulation error (program not found / custom instruction error), **or**
2. The service itself returns an internal 5xx error

Either case causes the wallet to display "Security verification failed."

### Why the ZK transaction is non-simulatable

- The Groth16 proof validation is only valid for a **specific Merkle root** at
  signing time. Roots change with every deposit. A simulation using stale state
  will always produce a "root not found" / "invalid proof" on-chain error.
- The nullifier PDAs must not already exist. Simulation cannot guarantee this.
- The program is built with **Pinocchio** (not Anchor), so it uses a custom
  discriminant scheme unfamiliar to most analysis tools.

---

## Reproduction Steps

### Requirements

- **Android device running Seeker** with the Seed Vault Wallet installed
- OR an Android emulator with Seeker Wallet / Solflare / any MWA-compatible wallet

### 1. Clone & install

```bash
git clone https://github.com/YOUR_ORG/seeker-security-repro.git
cd seeker-security-repro
npm install
```

### 2. Build & run on device

```bash
# Pre-build the native shell (required for MWA — Expo Go does NOT support MWA)
npx expo prebuild --platform android

# Install on a connected Android device / emulator
npx expo run:android
```

> **Important:** Mobile Wallet Adapter requires a **native build** (`expo run:android`
> or `expo prebuild` + Android Studio). It does NOT work in Expo Go.

### 3. Reproduce the error

1. Open the app on your Seeker device.
2. Tap **"Connect Seed Vault Wallet"** — approve the authorization in the Seed Vault.
3. Tap **"Sign Cloak Deposit Transaction"** (red button).
4. The Seed Vault opens and shows:
   ```
   Security verification failed
   We encountered a server error while attempting to verify this
   transaction for potential security risks.
   ```
5. Tap **"Sign Plain SOL Transfer"** (green button) as a control — this should
   sign successfully without the security error.

### Expected behavior vs. actual behavior

| Action | Expected | Actual on Seeker |
|--------|----------|-----------------|
| Sign SOL transfer | ✅ Normal signing UI | ✅ Works fine |
| Sign Cloak deposit | ✅ Normal signing UI | ❌ "Security verification failed" |

---

## Code Walk-through

### `app/index.tsx`

The entire reproduction is in this file. Key sections:

#### `buildCloakTransactInstruction(payer)`

Builds the exact instruction format that the Cloak SDK sends to the Shield Pool:

```typescript
// 0x00 = Transact discriminant (Pinocchio, non-Anchor)
const discriminant = new Uint8Array([0x00]);
const proof = new Uint8Array(256);        // Groth16 proof (8 × 32-byte field elements)
const publicInputs = new Uint8Array(264); // 8 public signals × 33 bytes each
```

In the real Cloak app, `proof` is generated by
[snarkjs](https://github.com/iden3/snarkjs) from a ZK circuit witness computed
client-side. For this reproduction, zeroed bytes are sufficient — the Seeker
security check fires before the transaction reaches simulation.

#### `signDepositTransaction()`

```typescript
await transact(async (wallet) => {
  await wallet.authorize({ identity: MWA_IDENTITY, chain: 'solana:devnet' });
  // This line triggers the Seeker security check:
  const signedTxs = await wallet.signTransactions({ transactions: [tx] });
});
```

#### `signSolTransferTransaction()`

Control case — sends a plain `SystemProgram.transfer` that Seeker can simulate
without issues. Demonstrates the error is specific to the Cloak program, not a
general MWA problem.

---

## Real Cloak App Context

In the production Cloak mobile app
(`/mobile/hooks/use-cloak-sdk.ts`), the signing flow is:

```typescript
// 1. Register viewing key (signMessage — separate MWA session)
await registerViewingKey(relayUrl, publicKey, stableNk, signMessage);

// 2. Generate ZK proof via WebView + snarkjs (~30–60 seconds)
const result = await sdkTransact({
  inputUtxos: [zeroInput],
  outputUtxos: [outputUtxo],
  externalAmount: depositAmount,   // bigint, lamports
  depositor: publicKey,
}, {
  connection, programId, relayUrl,
  signTransaction,   // ← MWA signTransactions wrapper
  signMessage,
  enforceViewingKeyRegistration: false,
});
```

The `signTransaction` callback ultimately calls `wallet.signTransactions([tx])` via
MWA — the same call that triggers the security verification error.

### Token support

The Cloak Shield Pool accepts:

| Token | Mainnet mint | Devnet mint |
|-------|-------------|-------------|
| SOL (native) | `So11111111111111111111111111111111111111112` | same |
| USDC | `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v` | `BRjpCHtyQLNCo8gqRUr8jtdAj5AjPYQaoqbvcZiHok1k` |
| USDT | `Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB` | — |

The error appears for **all three tokens** because the root cause is the program
itself being unrecognized, not the token mint.

---

## Questions for the Seeker Team

1. **Which security verification service** does the Seed Vault Wallet use?
   (Is this an internal Solana Mobile service, or a third-party provider like
   Blowfish / Dialect Blinks / etc.?)

2. **Is there a process to register or whitelist a program/domain** so users
   don't hit this error? (e.g., dApp registry, program whitelist, domain
   verification)

3. **Can the security verification service be configured to gracefully degrade**
   to a warning (rather than an error) when it cannot simulate a transaction from
   an unknown program?

4. **What criteria does the service use** to decide between "show warning" vs.
   "show error" when simulation fails?

---

## Project Structure

```
seeker-security-repro/
├── app/
│   ├── _layout.tsx      # Root layout (Buffer polyfill)
│   └── index.tsx        # All reproduction logic (single file)
├── app.json             # Expo config (scheme: seeker-repro)
├── babel.config.js
├── package.json         # Dependencies: expo ~54, MWA v2, web3.js v1
├── tsconfig.json
└── README.md
```

---

## Dependencies

| Package | Version | Purpose |
|---------|---------|---------|
| `expo` | ~54.0.21 | React Native framework |
| `expo-router` | ~6.0.10 | File-based navigation |
| `@solana-mobile/mobile-wallet-adapter-protocol` | ^2.2.5 | MWA core |
| `@solana-mobile/mobile-wallet-adapter-protocol-web3js` | ^2.2.5 | MWA + web3.js integration |
| `@solana/web3.js` | ^1.98.4 | Solana transaction building |
| `buffer` | ^6.0.3 | Node.js Buffer polyfill |

---

## Notes

- This app **does not attempt to submit** the transaction on-chain. It only
  requests the wallet to **sign** it (`signTransactions`), which is sufficient
  to trigger Seeker's security check.
- The reproduction works on devnet. The same behavior occurs on mainnet-beta
  with the production Cloak app.
- Mobile Wallet Adapter is **Android-only**. iOS uses Phantom's deep-link
  protocol and does not exhibit this behavior.
