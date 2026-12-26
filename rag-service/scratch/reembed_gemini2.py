"""Re-embed toàn bộ ChromaDB từ backup 2026-12-26 sang gemini-embedding-2 (2048 dims, xoay vòng 8 key).

Giữ nguyên 100% ids, documents, metadatas; ghi ra database/chroma_db.gemini2-new (có resume).
Chạy từ rag-service/: conda run --no-capture-output -n DL python -X utf8 scratch/reembed_gemini2.py
"""
import math
import sys
import time
from pathlib import Path

import chromadb

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from configs.GetConfig import config
from configs.setting import settings
from src.b_indexing.b1_embedding import EmbeddingService

SRC = Path(__file__).resolve().parent.parent.parent / "database" / "chroma_db.bak-2026-12-26"
DST = Path(__file__).resolve().parent.parent.parent / "database" / "chroma_db.gemini2-new"
BATCH = 16  # ~9k token/batch -> trải đều qua 8 key Gemini, rất xa trần 30k TPM/project


def main():
    emb = EmbeddingService(config=config, settings=settings)
    print(f"Provider={emb.provider} | Model={emb.model} | Dims={emb.dimensions} | Keys={len(emb._keys)}", flush=True)
    assert emb.model == "gemini-embedding-2", f"Unexpected model: {emb.model}"
    assert emb.dimensions == 2048, f"Unexpected dims: {emb.dimensions}"
    assert len(emb._keys) >= 1, "No Gemini keys found!"

    src = chromadb.PersistentClient(path=str(SRC))
    dst = chromadb.PersistentClient(path=str(DST))
    t_all = time.time()

    for name in ("policies_collection", "products_collection"):
        old = src.get_collection(name)
        data = old.get(include=["documents", "metadatas"])
        new = dst.get_or_create_collection(name, metadata={"hnsw:space": "cosine"})
        done = set(new.get(include=[])["ids"])
        todo = [i for i, x in enumerate(data["ids"]) if x not in done]
        print(f"[{name}] tổng={len(data['ids'])}, cần embed={len(todo)}", flush=True)
        for k in range(0, len(todo), BATCH):
            idx = todo[k:k + BATCH]
            docs = [data["documents"][i] for i in idx]
            vecs = emb.get_embeddings_batch(docs, task_type="RETRIEVAL_DOCUMENT", timeout=60, max_cycles=6)
            for v in vecs:
                if len(v) != emb.dimensions or any(math.isnan(x) or math.isinf(x) for x in v):
                    raise RuntimeError(f"Vector lỗi ở batch {k}: len={len(v)}")
            new.add(
                ids=[data["ids"][i] for i in idx],
                documents=docs,
                metadatas=[data["metadatas"][i] for i in idx],
                embeddings=vecs,
            )
            done_n = k + len(idx)
            if done_n % 160 == 0 or done_n == len(todo):
                print(f"  [{name}] {done_n}/{len(todo)} ({time.time() - t_all:.1f}s)", flush=True)
            # Nghỉ nhẹ 0.35s để giữ nhịp đều giữa các batch
            time.sleep(0.35)

        assert new.count() == len(data["ids"]), f"Count mismatch for {name}: {new.count()} != {len(data['ids'])}"
        print(f"[{name}] HOÀN TẤT: {new.count()} docs", flush=True)

    print(f"XONG TOÀN BỘ sau {time.time() - t_all:.1f}s -> {DST}", flush=True)


if __name__ == "__main__":
    main()
