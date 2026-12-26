"""Re-embed the existing Chroma collections with the new embedding model (16/12/2026).

Keeps ids, documents and metadata exactly; only the vectors change. Reads texts from the backup database/chroma_db.bak-2026-12-16 and writes vectors into the live
database/chroma_db (cosine space, as b0_vector_db creates it).
Run from rag-service/:  python -X utf8 scratch/reembed_chroma.py [batch]   (resumes: skips ids already in chroma_db_new)
"""
import json, sys, time, re
from pathlib import Path
import chromadb, requests

sys.path.insert(0, ".")
from configs.setting import settings
from configs.GetConfig import config

MODEL = config.embedding.active
SRC, DST = Path("../database/chroma_db.bak-2026-12-16"), Path("../database/chroma_db")  # source = backup of the old index (same texts), target = live index
BATCH = int(sys.argv[1]) if len(sys.argv) > 1 else 64  # free tier: ~50 requests/day, keep requests few

def clean(text):  # same as EmbeddingService.clean_image_urls, so documents and queries match
    text = re.sub(r'https?://\S+\.(?:png|jpg|jpeg|gif|webp)\S*', '', text or "", flags=re.IGNORECASE)
    return re.sub(r'/\S+\.(?:png|jpg|jpeg|gif|webp)', '', text, flags=re.IGNORECASE)

def embed(texts):
    for attempt in range(8):
        try:
            r = requests.post("https://openrouter.ai/api/v1/embeddings", timeout=120,
                              headers={"Authorization": f"Bearer {settings.OPENROUTER_API_KEY}"},
                              json={"model": MODEL, "input": [clean(t) for t in texts], "encoding_format": "float"})
        except requests.RequestException as error:  # dropped connection / DNS: wait and retry
            wait = min(60, 5 * 2 ** attempt)
            print(f"  mất kết nối ({type(error).__name__}) → chờ {wait}s", flush=True)
            time.sleep(wait)
            continue
        try:
            body = r.json()
        except ValueError:
            body = {"error": r.text[:200]}
        if r.status_code == 200 and "data" in body and len(body["data"]) == len(texts):
            return [d["embedding"] for d in sorted(body["data"], key=lambda d: d["index"])]
        wait = min(60, 5 * 2 ** attempt)
        print(f"  lỗi {r.status_code}: {str(body.get('error'))[:120]} → chờ {wait}s", flush=True)
        time.sleep(wait)
    raise SystemExit("embedding failed repeatedly")

src, dst = chromadb.PersistentClient(path=str(SRC)), chromadb.PersistentClient(path=str(DST))
print("model:", MODEL)
for name in ("policies_collection", "products_collection"):
    old = src.get_collection(name)
    data = old.get(include=["documents", "metadatas"])
    new = dst.get_or_create_collection(name, metadata={"hnsw:space": "cosine"})
    done = set(new.get(include=[])["ids"])
    todo = [i for i, x in enumerate(data["ids"]) if x not in done]
    print(f"{name}: {len(data['ids'])} văn bản, còn {len(todo)}", flush=True)
    for k in range(0, len(todo), BATCH):
        idx = todo[k:k + BATCH]
        vecs = embed([data["documents"][i] for i in idx])
        new.add(ids=[data["ids"][i] for i in idx], documents=[data["documents"][i] for i in idx],
                metadatas=[data["metadatas"][i] for i in idx], embeddings=vecs)
        if (k // BATCH) % 10 == 0:
            print(f"  {k + len(idx)}/{len(todo)}", flush=True)
    print(f"{name}: xong, {new.count()} văn bản", flush=True)
