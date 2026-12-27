#pragma once
// CUDA 13 promoted the graph-node APIs to the primary names: cudaStreamGetCaptureInfo (the v3 form, with the
// edge-data out parameter), cudaGraphAddNode (the v2 form, with the dependency-data parameter) and
// cudaStreamUpdateCaptureDependencies (the v2 form). On CUDA 12.x the same functions still carry their _v2 / _v3
// suffix, so map the names when the toolkit is older than 13.0. Same functions, same semantics.
#if defined(CUDART_VERSION) && CUDART_VERSION < 13000
#ifdef cudaStreamGetCaptureInfo
#undef cudaStreamGetCaptureInfo
#endif
#define cudaStreamGetCaptureInfo cudaStreamGetCaptureInfo_v3
#define cudaGraphAddNode cudaGraphAddNode_v2
#define cudaStreamUpdateCaptureDependencies cudaStreamUpdateCaptureDependencies_v2
#endif
