"""Single-stream Qwen4 regression/benchmark via the same DLL the server loads.
Run from the root with `python bench/sm75_qwen4.py --out build-rtx2080ti-z7/results.jsonl`.
"""
import argparse
import json
import os
import sys
from pathlib import Path
from time import perf_counter

from tokenizers import Tokenizer

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'server'))
from engine import Engine


def prompts(tok):
    def chat(text):
        prompt = ('<|im_start|>system\nReasoning effort is set to off.<|im_end|>\n'
                  f'<|im_start|>user\n{text}<|im_end|>\n<|im_start|>assistant\n<think></think>')
        return tok.encode(prompt, add_special_tokens=False).ids

    records = ''.join(f'记录{i:04d}：杭州今天晴，气温二十度。\n' +
                      ('本次唯一的验证码是 ZINC-7384。\n' if i == 90 else '') for i in range(208))
    return {
        'check': chat('Reply with exactly: QEngine SM75 test passed.'),
        'code': chat('Write a complete Python implementation of an LRU cache with an expiry time per key, '
                     'using only the standard library. Include type hints, docstrings, tests for expiry and '
                     'eviction, and explain the time complexity. Start with the code.'),
        'story': chat('请写一篇约一千字的科幻短篇小说。深夜，一个工程师发现服务器每秒都收到来自明天的一条日志。请直接从故事开始，有场景、有对话，不要提纲。'),
        'needle': chat('请直接回答材料里的验证码，只输出验证码本身。\n资料开始：\n' + records + '资料结束。请回答验证码。'),
    }


def run(engine, ids, k, limit, stops):
    engine.reset()
    engine.set_sampling(0)
    t0 = perf_counter()
    first, reused, slot = engine.start(ids, k=k)
    t1 = perf_counter()
    try:
        out = [first]
        steps = 0
        engine.set_limit(slot, limit - 1)
        while len(out) < limit and out[-1] not in stops:
            part = engine.step()
            if not part or min(part) < 0:
                raise RuntimeError(f'invalid decode step: {part!r}')
            steps += 1
            for token in part:
                out.append(token)
                if token in stops or len(out) == limit:
                    break
        t2 = perf_counter()
        return dict(prompt=len(ids), reused=reused, n=len(out), steps=steps,
                    ttft_ms=round((t1 - t0) * 1000, 2), tps=round((len(out) - 1) / max(t2 - t1, 1e-9), 2),
                    wall_ms=round((t2 - t0) * 1000, 2), ids=out)
    finally:
        engine.release(slot)


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--model', type=Path, default=ROOT / 'models/Qwen4-35B-A3B-KF4-DenseINT8-QEngine')
    ap.add_argument('--lib', type=Path, default=ROOT / 'build-rtx2080ti-z7/qflash_q35.dll')
    ap.add_argument('--ctx', type=int, default=8192)
    ap.add_argument('--out', type=Path, required=True)
    ap.add_argument('--k', type=int, choices=range(6), default=1, help='fixed MTP draft width; run a separate process for each k')
    ap.add_argument('--cases', nargs='+', default=['check', 'code', 'story', 'needle'])
    ap.add_argument('--gen', type=int, default=384)
    ap.add_argument('--repeat', type=int, default=3)
    args = ap.parse_args()
    if args.gen < 2 or args.repeat < 1:
        ap.error('expected --gen >= 2 and --repeat >= 1')
    for key, value in dict(FLASH_MAX_SEQS=1, FLASH_DFLASH=0, FLASH_MTP_CONF=0, FLASH_MTP_K=args.k).items():
        os.environ.setdefault(key, str(value))
    tok = Tokenizer.from_file(str(args.model / 'tokenizer.json'))
    cases = prompts(tok)
    stops = {tok.token_to_id(x) for x in ('<|im_end|>', '<|endoftext|>')}
    expected = {'check': 'QEngine SM75 test passed.', 'needle': 'ZINC-7384'}
    if any(c not in cases for c in args.cases):
        ap.error(f'choose cases from {list(cases)}')
    settings = {k: v for k, v in os.environ.items() if k.startswith(('FLASH_', 'QE_DN_'))}
    print('settings:', settings, flush=True)
    engine = Engine(str(args.model.resolve()), devices='0', max_t=args.ctx, lib_path=str(args.lib.resolve()))
    try:
        print('capacity:', engine.max_t, 'slots:', len(engine.slots), flush=True)
        with args.out.open('x', encoding='utf-8') as f:
            run(engine, cases['code'], args.k, 32, stops)  # prime the graph; not a measurement
            for rep in range(args.repeat):
                for name in args.cases:
                    limit = 32 if name in expected else args.gen
                    res = run(engine, cases[name], args.k, limit, stops)
                    text = tok.decode(res['ids'], skip_special_tokens=True)
                    res.update(rep=rep, case=name, k=args.k, text=text, settings=settings)
                    print({a: v for a, v in res.items() if a not in ('ids', 'text', 'settings')},
                          repr(text[:65]), flush=True)
                    f.write(json.dumps(res, ensure_ascii=False) + '\n')
                    f.flush()
                    if name in expected and text.strip() != expected[name]:
                        raise ValueError(f'{name} failed: {text!r}')
    finally:
        engine.close()


if __name__ == '__main__':
    main()
