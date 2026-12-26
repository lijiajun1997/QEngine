"""Single-user Qwen4 prefill/TTFT benchmark for CUDA builds (including SM75)."""
import argparse
import json
import os
import sys
from pathlib import Path
from time import perf_counter

from tokenizers import Tokenizer

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "server"))
from engine import Engine


def make_ids(tok, target):
    pre = "<|im_start|>system\nReasoning effort is set to off.<|im_end|>\n<|im_start|>user\n"
    post = "<|im_end|>\n<|im_start|>assistant\n<think></think>"
    a = tok.encode(pre, add_special_tokens=False).ids
    b = tok.encode(post, add_special_tokens=False).ids
    room = target - len(a) - len(b)
    if room < 1:
        raise ValueError(f"target {target} is smaller than chat framing ({len(a) + len(b) + 1})")
    chunk = tok.encode("记录：服务器每秒写入一条日志，杭州晴，温度二十度。请求编号 7F2A。\n", add_special_tokens=False).ids
    body = (chunk * ((room + len(chunk) - 1) // len(chunk)))[:room]
    return a + body + b


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--model", type=Path, default=ROOT / "models/Qwen4-35B-A3B-KF4-DenseINT8-QEngine")
    ap.add_argument("--lib", type=Path, default=ROOT / "build-rtx2080ti-z7/qflash_q35.dll")
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--sizes", nargs="+", type=int, default=[512, 2048, 4096, 7168])
    ap.add_argument("--repeat", type=int, default=3)
    ap.add_argument("--ctx", type=int, default=8192)
    ap.add_argument("--k", type=int, default=0, help="MTP width; 0 isolates prefill/first-token latency")
    ap.add_argument("--hcu3", choices=("0", "1"))
    ap.add_argument("--dnf-prep2", choices=("1", "3"))
    args = ap.parse_args()
    if args.repeat < 1 or args.ctx < max(args.sizes):
        ap.error("repeat must be positive and ctx must cover every prompt size")

    # Benchmark the production single-user shape; only explicit CLI overrides replace caller env values.
    defaults = {"FLASH_MAX_SEQS": "1", "FLASH_DFLASH": "0", "FLASH_MTP_CONF": "0", "FLASH_MTP_K": str(args.k)}
    for key, value in defaults.items():
        os.environ.setdefault(key, value)
    overrides = {
        "FLASH_HCU3": args.hcu3,
        "QE_DNF_PREP2": args.dnf_prep2,
    }
    for key, value in overrides.items():
        if value is not None:
            os.environ[key] = value

    tok = Tokenizer.from_file(str(args.model / "tokenizer.json"))
    samples = [(n, make_ids(tok, n)) for n in args.sizes]
    settings = {k: v for k, v in sorted(os.environ.items()) if k.startswith(("FLASH_", "QE_"))}
    print("settings:", settings, flush=True)
    eng = Engine(str(args.model.resolve()), devices="0", max_t=args.ctx, lib_path=str(args.lib.resolve()))
    try:
        eng.set_sampling(0)
        eng.reset()
        _, _, slot = eng.start(make_ids(tok, 128), k=args.k)
        eng.release(slot)  # warm allocator / graph paths; not a sample
        with args.out.open("x", encoding="utf-8") as f:
            for rep in range(args.repeat):
                for target, ids in samples:
                    eng.reset()
                    t0 = perf_counter()
                    first, reused, slot = eng.start(ids, k=args.k)
                    elapsed = perf_counter() - t0
                    eng.release(slot)
                    row = {
                        "rep": rep,
                        "prompt": len(ids),
                        "target": target,
                        "reused": reused,
                        "k": args.k,
                        "ttft_ms": round(elapsed * 1000, 3),
                        "input_tok_s": round(len(ids) / max(elapsed, 1e-9), 2),
                        "first_token": first,
                        "settings": settings,
                        "lib": str(args.lib.resolve()),
                    }
                    f.write(json.dumps(row, ensure_ascii=False) + "\n")
                    f.flush()
                    print(row, flush=True)
    finally:
        eng.close()


if __name__ == "__main__":
    main()