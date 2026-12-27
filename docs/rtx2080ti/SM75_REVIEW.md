# QEngine SM75 (RTX 2080 Ti) — review notes for this deployment

Repo: `E:\ai\QEngine`, branch `codex/sm75-qwen4-rtx2080ti` (6a986bf) vs upstream `main` (53987b4).
Card: RTX 2080 Ti, 22 GB (sm_75), driver 621.47, Windows 11, 32 GB RAM.
Build: CUDA 12.9.1 (redist) + MSVC 14.44 (VS 2022 17.14) + Ninja, `-DCMAKE_CUDA_ARCHITECTURES=75`.

The fork's diff touches 50 files (+1136/-501): a new `src/common/kernels/sm75_compat.cuh` shim plus
Turing branches in the shared GEMM/GEMV/attention kernels and the QFN engine.

## Fixed here (real bugs, both verified against the source and rebuilt)

### 1. The Turing copy fallback lost `cp.async.cg`'s L1 bypass — `src/common/kernels/sm75_compat.cuh:216-228`
Upstream copies the MoE activation rows and the per-group scales with `cp.async.cg` (L2 only). The upstream
comment names the exact hazard: *"the row was fp16 activations until k_act_to_q rewrote it in place, so an L1
line of the old bytes must not serve it"*. The fork's fallback used a plain `ld.global`, which **is** served
by L1 on Turing → stale activation scales / garbage MoE gates, intermittently.

Fix: use `__ldcg` for the 16-byte and 8-byte paths (keeps L2-only semantics, matching `.cg`); the 4-byte path
stays a plain load (upstream is `.ca` there, L1 is correct).

### 2. A lost zero-fill — `src/models/qfn/kernels/moe_prefill_quant.cuh:509`
Upstream: `cp.async.cg.shared.global [dst],[src], 16, 8;` (16-byte slot, 8-byte source, rest zero-filled).
The fork replaced it with `qe_cp_async_u(dst, src, 16, 16)` → the high half of the scale slot now holds the
stale fp16 activation bytes instead of zeros, and the **sm_80+ path changed too** (`.cg ...,16,16` instead
of `.cg ...,16,8`), which upstream forbids.

Fix: `qe_cp_async_u(dst, src, 16, 8)` → byte-identical to upstream on sm_80+, correct zero-fill on Turing.

### 3. The QSA prefill attention asked for more shared memory than Turing has — the server aborted
`src/models/qfn/step_layer.cuh:886` (original line): the `k_qsa_pfsel` path calls
`cudaFuncSetAttribute(k_qsa_pfsel, ..., qpf_smem(lbmax))` with **88,192 B** of dynamic shared memory.
Turing's opt-in maximum is 65,536 B → the call returns `cudaErrorInvalidValue` → `CUDA_CHECK` → the
engine's fatal handler ends the process (`abort()`), and the server dies with
`CUDA error cudaErrorInvalidValue at src\models\qfn\step_layer.cuh:886`.

It hit a real session: after a 16,160-token prompt and a 13,587-token answer, the next turn's
prefill batch (44 rows at position 29,746) entered that branch and killed the server.

`qpf_smem()` is a compile-time constant (it does not depend on `lbmax`), so on sm_75 the branch can
never succeed. Fix: the branch is only taken when the card's **own** opt-in maximum
(`cudaDevAttrMaxSharedMemoryPerBlockOptin` of the worker's `dev_`) covers the request; otherwise the
row path (`k_qsa_dec` / `k_qsa_rowt`) takes over. The engine now logs it once:

```
[flash] rank 0: k_qsa_pfsel wants 88192 B of shared memory, the card allows 65536 B: the QSA prefill attention runs the row path
```

Verified after the fix: 7 continuing turns on a 39K context (the shape that crashed: the client
re-sends the whole history, so only the new rows are prefilled) run clean, prefill ~4,800 tok/s,
decode 150-199 tok/s.

## Verified correct (do not "fix" these again)

* **INT8 MMA result layout** (`qe_mma_s8_s8_m16n8k32` / `qe_mma_s8_u8_m16n8k32`). Measured on the card:
  `mma.m8n8k16.s32.s8.s8.s32` has D = **column split inside one row** — `c0 = (row g, col 2·t4)`,
  `c1 = (row g, col 2·t4+1)`. The shim's sm75 branch therefore yields
  `c[0..1] = (token g, weight n0/n1)` and `c[2..3] = (token g+8, weight n0/n1)`, which is exactly what the
  consumer expects (`prefill_quant.cuh:471-473`). A review claimed `c[1]`/`c[2]` are exchanged — that is a
  mis-transcription of the consumer; the shim is right.
* **FP16/BF16 MMA splits** (`qe_mma_f16_f32`, `qe_mma_f16_f16`, `qe_mma_bf16_f32`): the `{a0,a1}+b0` then
  `{a2,a3}+b1` pairing matches the Ampere k16 layout, and the k8/k16 D layouts are identical.
* **`qe_reduce_max_sync` / `qe_reduce_min_sync`** (`sm75_compat.cuh:259-276`): correct (max keeps the larger,
  min the smaller) and the butterfly leaves the result in every lane. Verified by compiling the shipped
  header and running it: max → 32, min → 1, all lanes equal.
* **Barrier structure**: every reviewed pipeline keeps `issue copies → wait → __syncthreads()`; the fork only
  replaced the primitives, so the (synchronous) Turing copy plus the existing barrier gives the same
  ordering. No live missing-barrier race, no live divergent `__syncthreads()`.

## Open risks (reported, not patched — each needs its own careful change)

| Severity | Where | Issue | Reachability here |
|---|---|---|---|
| major | `src/common/kernels/gemm_select.cuh:359-365` | `gemm_q8_cfg` asks for up to 94,208 B of dynamic shared memory; Turing's opt-in limit is 65,536 B → `cudaFuncSetAttribute` fails → `CUDA_CHECK` aborts the process. The fork added a device-limit fallback in `dn_chunk.cu` but not here. | **Not hit**: that path is `w.bits==8` (INT8 checkpoints). Checkpoint B is INT4. A Q8 export would abort at load. |
| major | `src/common/kernels/gemm_select.cuh:277-292` | legacy `gemm_i8_kernel` with ci=2/3 → 89,088–95,232 B → same abort. The new guard only catches `var >= 2`. | Not hit (`QE_PREFILL_INT8_KERNEL=0` + var==0 only). |
| major | `sm75_compat.cuh:52-81` | bf16→fp16 conversion narrows the range: \|x\| > 65504 becomes inf, < 6e-5 loses bits. The B operand of the W4 GEMV is the **raw** activation (unscaled). | Latent: Qwen4 activations are far inside fp16 range in practice. A model with massive activations (>6.5e4) would produce inf/NaN tiles. |
| major | `src/models/qfn/prefill_quant.cuh` (`k_rows_q` = 101,376 B) and `prefill_quant.cuh:694-696` (`k_qsa_pfsel` = 88,192 B) | no device-limit guard → launch failure / `CUDA_CHECK` abort. | `k_rows_q` only with >1 card (`agq_on_`); `k_qsa_pfsel` only with `FLASH_PFSEL_MAX>0` (Qwen4 default 0). |
| major | `src/models/qfn/load.cuh:355-361` + `step_layer.cuh:916` | the QD_SMEM (68,096 B) fallback is defeated by `FLASH_QD_KV1=0`: the device limit must override the user switch. | Only if `FLASH_QD_KV1=0` is set (default 1). |
| minor | `sm75_compat.cuh:15-45` | the capability helpers answer for the **current** device (`cudaGetDevice`), not the worker's `dev_`; the cache refreshes on a device switch, but a stale current device picks the wrong kernel path. | Design risk; no wrong result observed here. |
| minor | `sm75_compat.cuh:188-199` | the mbarrier wait falls back to a **block** barrier; a warp-specialized MB=true kernel would deadlock on Turing instead of failing loudly. | Dormant: every MB=true instantiation is disabled on sm_75 today. |
| minor | `src/common/kernels/dn_chunk.cu:1370-1374` | `dn_chunk_min()` returns 0 on Turing (kPrepSmem 91,136 B > 65,536) → the chunked delta-net is off, so the fork's own 2-block fallback (`prep2 = 1`, line 1437) is unreachable dead code. | Performance only: the recurrent delta-net runs instead. |
| minor | `src/common/kernels/dn_chunk.cu:1477-1491` | the scan fallback is exactly 65,536 B (zero headroom) and `set_smem` aborts on refusal. | Latent (the path is disabled by the row above). |
| minor | `src/common/kernels/skinny.cu:47-52` | `qe_cp_async` is called with an already-shared address → `__cvta_generic_to_shared` applied twice. | Latent: `skinny_use()` is false on Turing. |
| minor | `src/common/kernels/gemv_q8.cuh:385` | `prefetch.global.L2::evict_last` downgraded to `prefetch.global.L2` without an arch guard (::evict_last needs sm_80+). | Works on Turing; loses the hint on Ampere/Ada. |
| minor | `sm75_compat.cuh:278-281` | `#define __reduce_max_sync qe_reduce_max_sync` shadows a CUDA builtin name. | Compiles today. |

## Local build fixes (needed for CUDA 12.9, not sm75-specific)

The fork targets CUDA 13.1; the driver on this machine was 551.52 (CUDA 12.4), so the build uses **CUDA 12.9.1**
(CUDA 13 needs driver ≥ 580). Two small changes were needed:

1. `src/common/cuda_graph_compat.h` (new) + one include in `src/models/qfn/engine.cu`: CUDA 13 promoted
   `cudaStreamGetCaptureInfo` (v3 form), `cudaGraphAddNode` (v2 form) and `cudaStreamUpdateCaptureDependencies`
   (v2 form) to the primary names; on 12.x they keep the `_v2`/`_v3` suffix. Same functions, same semantics.
2. `src/models/qfn/step_layer.cuh:1106` and `src/models/qfn/step.cuh:918`: a `static const` local inside an
   if-init statement trips the nvcc 12.9 front end ("internal error: find_local_static_variable_init");
   the static was moved one line up (same semantics).

With the driver now at 621.47 the engine can also be rebuilt with CUDA 13.1 exactly as upstream tests it
(the two changes above then become unnecessary).
