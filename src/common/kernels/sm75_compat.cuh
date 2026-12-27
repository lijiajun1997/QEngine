// Turing (sm_75) compatibility helpers for QFN/Qwen4.
// Ampere keeps the native BF16 + cp.async fast path. Turing uses its native
// m16n8k8 FP16 Tensor Core instruction twice for every Ampere k16 step and
// synchronous shared-memory copies. This keeps the hot GEMV/GEMM math on Tensor
// Cores while avoiding unsupported sm_80 PTX.
#pragma once
#if defined(__CUDACC__)
#include <cuda_bf16.h>
#include <cuda_fp16.h>
#include <stdint.h>

// Host-side capability check for dispatchers that must not launch mbarrier pipelines on Turing.
// Cache per calling thread and current device: workers may switch devices between requests.
#if defined(__CUDACC__)
__host__ inline bool qe_current_device_supports_mbarrier() {
    static thread_local int cached_device = -1;
    static thread_local bool cached_support = false;
    int device = -1;
    CUDA_CHECK(cudaGetDevice(&device));
    if (device != cached_device) {
        int major = 0;
        CUDA_CHECK(cudaDeviceGetAttribute(&major, cudaDevAttrComputeCapabilityMajor, device));
        cached_support = major >= 8;
        cached_device = device;
    }
    return cached_support;
}
#endif

// Runtime opt-in dynamic shared-memory limit used by architecture-aware kernel dispatch.
// Cache per thread/device because workers can switch the current CUDA device.
#if defined(__CUDACC__)
__host__ inline int qe_current_device_max_dynamic_smem() {
    static thread_local int cached_device = -1;
    static thread_local int cached_limit = 0;
    int device = -1;
    CUDA_CHECK(cudaGetDevice(&device));
    if (device != cached_device) {
        int limit = 0;
        CUDA_CHECK(cudaDeviceGetAttribute(&limit, cudaDevAttrMaxSharedMemoryPerBlockOptin, device));
        cached_limit = limit;
        cached_device = device;
    }
    return cached_limit;
}
#endif

__device__ __forceinline__ void* qe_shared_to_generic(unsigned smem) {
    return reinterpret_cast<void*>(__cvta_shared_to_generic(smem));
}

__device__ __forceinline__ uint32_t qe_bf16x2_to_f16x2(uint32_t v) {
    const __nv_bfloat162 b = *reinterpret_cast<const __nv_bfloat162*>(&v);
    const float2 f = __bfloat1622float2(b);
    const __half2 h = __floats2half2_rn(f.x, f.y);
    return *reinterpret_cast<const uint32_t*>(&h);
}

// One logical Ampere k16 BF16 MMA. Turing has no BF16 MMA and no k16 shape;
// convert the fragments to FP16 and issue the two native k8 operations.
__device__ __forceinline__ void qe_mma_bf16_f32(float c[4], const uint32_t a[4], uint32_t b0, uint32_t b1) {
#if defined(__CUDA_ARCH__) && __CUDA_ARCH__ >= 800
    asm volatile("mma.sync.aligned.m16n8k16.row.col.f32.bf16.bf16.f32 {%0,%1,%2,%3}, {%4,%5,%6,%7}, {%8,%9}, {%0,%1,%2,%3};"
                 : "+f"(c[0]), "+f"(c[1]), "+f"(c[2]), "+f"(c[3])
                 : "r"(a[0]), "r"(a[1]), "r"(a[2]), "r"(a[3]), "r"(b0), "r"(b1));
#elif defined(__CUDA_ARCH__) && __CUDA_ARCH__ >= 750
    const uint32_t ah0 = qe_bf16x2_to_f16x2(a[0]);
    const uint32_t ah1 = qe_bf16x2_to_f16x2(a[1]);
    const uint32_t ah2 = qe_bf16x2_to_f16x2(a[2]);
    const uint32_t ah3 = qe_bf16x2_to_f16x2(a[3]);
    const uint32_t bh0 = qe_bf16x2_to_f16x2(b0), bh1 = qe_bf16x2_to_f16x2(b1);
    asm volatile("mma.sync.aligned.m16n8k8.row.col.f32.f16.f16.f32 {%0,%1,%2,%3}, {%4,%5}, {%6}, {%0,%1,%2,%3};"
                 : "+f"(c[0]), "+f"(c[1]), "+f"(c[2]), "+f"(c[3])
                 : "r"(ah0), "r"(ah1), "r"(bh0));
    asm volatile("mma.sync.aligned.m16n8k8.row.col.f32.f16.f16.f32 {%0,%1,%2,%3}, {%4,%5}, {%6}, {%0,%1,%2,%3};"
                 : "+f"(c[0]), "+f"(c[1]), "+f"(c[2]), "+f"(c[3])
                 : "r"(ah2), "r"(ah3), "r"(bh1));
#else
    (void)c; (void)a; (void)b0; (void)b1;
#endif
}

// One logical Ampere k16 FP16->FP32 MMA. The fragments are already FP16.
__device__ __forceinline__ void qe_mma_f16_f32(float c[4], const uint32_t a[4], uint32_t b0, uint32_t b1) {
#if defined(__CUDA_ARCH__) && __CUDA_ARCH__ >= 800
    asm volatile("mma.sync.aligned.m16n8k16.row.col.f32.f16.f16.f32 {%0,%1,%2,%3}, {%4,%5,%6,%7}, {%8,%9}, {%0,%1,%2,%3};"
                 : "+f"(c[0]), "+f"(c[1]), "+f"(c[2]), "+f"(c[3])
                 : "r"(a[0]), "r"(a[1]), "r"(a[2]), "r"(a[3]), "r"(b0), "r"(b1));
#elif defined(__CUDA_ARCH__) && __CUDA_ARCH__ >= 750
    asm volatile("mma.sync.aligned.m16n8k8.row.col.f32.f16.f16.f32 {%0,%1,%2,%3}, {%4,%5}, {%6}, {%0,%1,%2,%3};"
                 : "+f"(c[0]), "+f"(c[1]), "+f"(c[2]), "+f"(c[3]) : "r"(a[0]), "r"(a[1]), "r"(b0));
    asm volatile("mma.sync.aligned.m16n8k8.row.col.f32.f16.f16.f32 {%0,%1,%2,%3}, {%4,%5}, {%6}, {%0,%1,%2,%3};"
                 : "+f"(c[0]), "+f"(c[1]), "+f"(c[2]), "+f"(c[3]) : "r"(a[2]), "r"(a[3]), "r"(b1));
#else
    (void)c; (void)a; (void)b0; (void)b1;
#endif
}
// One logical Ampere k16 FP16->FP16 MMA, used by the low-precision decode path.
__device__ __forceinline__ void qe_mma_f16_f16(uint32_t c[2], const uint32_t a[4], uint32_t b0, uint32_t b1) {
#if defined(__CUDA_ARCH__) && __CUDA_ARCH__ >= 800
    asm volatile("mma.sync.aligned.m16n8k16.row.col.f16.f16.f16.f16 {%0,%1}, {%2,%3,%4,%5}, {%6,%7}, {%0,%1};"
                 : "+r"(c[0]), "+r"(c[1])
                 : "r"(a[0]), "r"(a[1]), "r"(a[2]), "r"(a[3]), "r"(b0), "r"(b1));
#elif defined(__CUDA_ARCH__) && __CUDA_ARCH__ >= 750
    asm volatile("mma.sync.aligned.m16n8k8.row.col.f16.f16.f16.f16 {%0,%1}, {%2,%3}, {%4}, {%0,%1};"
                 : "+r"(c[0]), "+r"(c[1]) : "r"(a[0]), "r"(a[1]), "r"(b0));
    asm volatile("mma.sync.aligned.m16n8k8.row.col.f16.f16.f16.f16 {%0,%1}, {%2,%3}, {%4}, {%0,%1};"
                 : "+r"(c[0]), "+r"(c[1]) : "r"(a[2]), "r"(a[3]), "r"(b1));
#else
    (void)c; (void)a; (void)b0; (void)b1;
#endif
}


// One logical Ampere INT8 m16n8k32 MMA. Turing has the native m8n8k16
// instruction instead. The fragment mapping below is the same mapping used by
// Strata's sm75 dense INT8 path: C[0:2] covers A fragments a0/a2 and C[2:4]
// covers a1/a3. Keeping the four C registers in-place preserves QEngine's
// packed W4A8 layouts and lets the sm80 path remain a single native MMA.
__device__ __forceinline__ void qe_mma_s8_s8_m16n8k32(uint32_t c[4], const uint32_t a[4], uint32_t b0,
                                                      uint32_t b1) {
#if defined(__CUDA_ARCH__) && __CUDA_ARCH__ >= 800
    asm volatile("mma.sync.aligned.m16n8k32.row.col.s32.s8.s8.s32 {%0,%1,%2,%3}, {%4,%5,%6,%7}, {%8,%9}, {%0,%1,%2,%3};"
                 : "+r"(c[0]), "+r"(c[1]), "+r"(c[2]), "+r"(c[3])
                 : "r"(a[0]), "r"(a[1]), "r"(a[2]), "r"(a[3]), "r"(b0), "r"(b1));
#elif defined(__CUDA_ARCH__) && __CUDA_ARCH__ >= 750
    asm volatile("mma.sync.aligned.m8n8k16.row.col.s32.s8.s8.s32 {%0,%1}, {%2}, {%3}, {%0,%1};"
                 "mma.sync.aligned.m8n8k16.row.col.s32.s8.s8.s32 {%0,%1}, {%4}, {%5}, {%0,%1};"
                 : "+r"(c[0]), "+r"(c[1])
                 : "r"(a[0]), "r"(b0), "r"(a[2]), "r"(b1));
    asm volatile("mma.sync.aligned.m8n8k16.row.col.s32.s8.s8.s32 {%0,%1}, {%2}, {%3}, {%0,%1};"
                 "mma.sync.aligned.m8n8k16.row.col.s32.s8.s8.s32 {%0,%1}, {%4}, {%5}, {%0,%1};"
                 : "+r"(c[2]), "+r"(c[3])
                 : "r"(a[1]), "r"(b0), "r"(a[3]), "r"(b1));
#else
    (void)c; (void)a; (void)b0; (void)b1;
#endif
}

// Signed-A / unsigned-B version used by the W4A8 activation-as-A kernels.
__device__ __forceinline__ void qe_mma_s8_u8_m16n8k32(uint32_t c[4], const uint32_t a[4], uint32_t b0,
                                                      uint32_t b1) {
#if defined(__CUDA_ARCH__) && __CUDA_ARCH__ >= 800
    asm volatile("mma.sync.aligned.m16n8k32.row.col.s32.s8.u8.s32 {%0,%1,%2,%3}, {%4,%5,%6,%7}, {%8,%9}, {%0,%1,%2,%3};"
                 : "+r"(c[0]), "+r"(c[1]), "+r"(c[2]), "+r"(c[3])
                 : "r"(a[0]), "r"(a[1]), "r"(a[2]), "r"(a[3]), "r"(b0), "r"(b1));
#elif defined(__CUDA_ARCH__) && __CUDA_ARCH__ >= 750
    asm volatile("mma.sync.aligned.m8n8k16.row.col.s32.s8.u8.s32 {%0,%1}, {%2}, {%3}, {%0,%1};"
                 "mma.sync.aligned.m8n8k16.row.col.s32.s8.u8.s32 {%0,%1}, {%4}, {%5}, {%0,%1};"
                 : "+r"(c[0]), "+r"(c[1])
                 : "r"(a[0]), "r"(b0), "r"(a[2]), "r"(b1));
    asm volatile("mma.sync.aligned.m8n8k16.row.col.s32.s8.u8.s32 {%0,%1}, {%2}, {%3}, {%0,%1};"
                 "mma.sync.aligned.m8n8k16.row.col.s32.s8.u8.s32 {%0,%1}, {%4}, {%5}, {%0,%1};"
                 : "+r"(c[2]), "+r"(c[3])
                 : "r"(a[1]), "r"(b0), "r"(a[3]), "r"(b1));
#else
    (void)c; (void)a; (void)b0; (void)b1;
#endif
}


// Barrier helpers for pipelines that use mbarrier on Ampere. Turing has no
// mbarrier instruction; its synchronous global->shared fallback uses a block
// barrier at the consumer side instead. Arrive/init are deliberately no-ops on
// sm75 because a barrier cannot be arrived at by only one producer lane there.
__device__ __forceinline__ void qe_mbarrier_init(unsigned addr, unsigned count) {
#if defined(__CUDA_ARCH__) && __CUDA_ARCH__ >= 800
    asm volatile("mbarrier.init.shared.b64 [%0], %1;" : : "r"(addr), "r"(count) : "memory");
#else
    (void)addr; (void)count;
#endif
}
__device__ __forceinline__ void qe_mbarrier_arrive(unsigned addr) {
#if defined(__CUDA_ARCH__) && __CUDA_ARCH__ >= 800
    unsigned long long state;
    asm volatile("mbarrier.arrive.shared.b64 %0, [%1];" : "=l"(state) : "r"(addr) : "memory");
#else
    (void)addr;
#endif
}
__device__ __forceinline__ void qe_cp_async_mbarrier_arrive(unsigned addr) {
#if defined(__CUDA_ARCH__) && __CUDA_ARCH__ >= 800
    asm volatile("cp.async.mbarrier.arrive.noinc.shared.b64 [%0];" : : "r"(addr) : "memory");
#else
    (void)addr;
#endif
}
__device__ __forceinline__ bool qe_mbarrier_test_wait(unsigned addr, unsigned parity) {
#if defined(__CUDA_ARCH__) && __CUDA_ARCH__ >= 800
    uint32_t ok;
    asm volatile("{ .reg .pred p; mbarrier.test_wait.parity.shared.b64 p, [%1], %2; selp.u32 %0, 1, 0, p; }"
                 : "=r"(ok) : "r"(addr), "r"(parity) : "memory");
    return ok != 0;
#else
    (void)addr; (void)parity;
    __syncthreads();
    return true;
#endif
}

// Copy to a shared address represented as the 32-bit address returned by
// __cvta_generic_to_shared. src_bytes supports cp.async's zero-fill form.
__device__ __forceinline__ void qe_cp_async_u(unsigned smem, const void* gmem, int bytes, int src_bytes = -1) {
#if defined(__CUDA_ARCH__) && __CUDA_ARCH__ >= 800
    const int n = src_bytes < 0 ? bytes : src_bytes;
    if (bytes == 16) asm volatile("cp.async.cg.shared.global [%0], [%1], 16, %2;" : : "r"(smem), "l"(gmem), "r"(n) : "memory");
    else if (bytes == 8) asm volatile("cp.async.ca.shared.global [%0], [%1], 8, %2;" : : "r"(smem), "l"(gmem), "r"(n) : "memory");
    else asm volatile("cp.async.ca.shared.global [%0], [%1], 4, %2;" : : "r"(smem), "l"(gmem), "r"(n) : "memory");
#else
    const int n = src_bytes < 0 ? bytes : src_bytes;
    unsigned char* d = reinterpret_cast<unsigned char*>(qe_shared_to_generic(smem));
    const unsigned char* s = reinterpret_cast<const unsigned char*>(gmem);
    // cp.async already requires natural alignment for both addresses. Use the
    // corresponding wide LD/ST on Turing, not 16 separate byte transactions.
    // Never touch the source of a predicated-off copy (it may be out of range).
    if (n == bytes || n == 0) {
        // cp.async.cg (16 / 8 bytes) bypasses L1: the source rows are rewritten in place
        // (k_act_to_q), so an L1 line of the old bytes must not serve them. __ldcg keeps
        // the L2-only semantics; the 4-byte path is cp.async.ca upstream (L1 is fine there).
        if (bytes == 16) {
            const uint4 v = n ? __ldcg(reinterpret_cast<const uint4*>(s)) : uint4{};
            *reinterpret_cast<uint4*>(d) = v;
            return;
        }
        if (bytes == 8) {
            const uint2 v = n ? __ldcg(reinterpret_cast<const uint2*>(s)) : uint2{};
            *reinterpret_cast<uint2*>(d) = v;
            return;
        }
        if (bytes == 4) {
            *reinterpret_cast<uint32_t*>(d) = n ? *reinterpret_cast<const uint32_t*>(s) : 0u;
            return;
        }
    }
    for (int i = 0; i < bytes; ++i) d[i] = i < n ? s[i] : 0;
#endif
}

__device__ __forceinline__ void qe_cp_async(void* smem, const void* gmem, int bytes, bool pred = true) {
    qe_cp_async_u((unsigned)__cvta_generic_to_shared(smem), gmem, bytes, pred ? bytes : 0);
}

__device__ __forceinline__ void qe_cp_async_commit() {
#if !defined(__CUDA_ARCH__) || __CUDA_ARCH__ >= 800
    asm volatile("cp.async.commit_group;" ::: "memory");
#endif
}
template <int N>
__device__ __forceinline__ void qe_cp_async_wait() {
#if !defined(__CUDA_ARCH__) || __CUDA_ARCH__ >= 800
    asm volatile("cp.async.wait_group %0;" : : "n"(N) : "memory");
#else
    // A synchronous copy has already completed for this thread. Like
    // cp.async.wait_group, this is NOT a CTA barrier; callers synchronize
    // consumers explicitly, and some waits are in warp-only branches.
    asm volatile("" ::: "memory");
#endif
}


// CUDA exposes __reduce_{min,max}_sync only for newer architectures.  QFN
// uses them for warp-local scheduling decisions; on Turing the equivalent is
// the ordinary shuffle tree.  Keep the native intrinsic on sm80+.
template <typename T>
__device__ __forceinline__ T qe_reduce_max_sync(unsigned mask, T v) {
    // redux.sync returns the reduction to every participating lane. A down-shuffle
    // tree only leaves the complete result in lane 0, which breaks QFN router ties.
    for (int d = 16; d > 0; d >>= 1) {
        const T x = __shfl_xor_sync(mask, v, d);
        v = v > x ? v : x;
    }
    return v;
}
template <typename T>
__device__ __forceinline__ T qe_reduce_min_sync(unsigned mask, T v) {
    for (int d = 16; d > 0; d >>= 1) {
        const T x = __shfl_xor_sync(mask, v, d);
        v = v < x ? v : x;
    }
    return v;
}

#if defined(__CUDA_ARCH__) && __CUDA_ARCH__ < 800
#define __reduce_max_sync qe_reduce_max_sync
#define __reduce_min_sync qe_reduce_min_sync
#endif
#endif  // __CUDACC__
