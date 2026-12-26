"""Add Supabase products that are missing from Chroma products_collection (16/12/2026).

Document text = DataFormatter output with " | ID: <id>" on the first line, as in the existing index.
Run from rag-service/:  python -X utf8 scratch/add_missing_products.py [--dry]
"""
import sys, re, requests
sys.path.insert(0, ".")
import chromadb
from configs.setting import settings
from configs.GetConfig import config
from supabase import create_client
from src.a_ingestion.a3_formatter import DataFormatter

col = chromadb.PersistentClient(path="../database/chroma_db").get_collection("products_collection")
have = {str(m.get("product_id")) for m in col.get(include=["metadatas"])["metadatas"]}
sb = create_client(settings.SUPABASE_URL, settings.SUPABASE_SERVICE_ROLE_KEY)
rows = []
for off in range(0, 5000, 1000):
    part = sb.table("products").select("*").range(off, off + 999).execute().data
    rows += part
    if len(part) < 1000:
        break
sample = sb.table("products").select("*").eq("id", "136045").execute().data[0]
price_col = next(c for c in ("final_price", "special_price", "price") if sample.get(c) is not None and float(sample[c]) == 13990000.0)
print("cột giá trong metadata:", price_col)
missing = [r for r in rows if str(r["id"]) not in have]
fmt = DataFormatter()
docs, metas, ids = [], [], []
for r in missing:
    text = fmt.format_product_to_text(r)
    first, _, rest = text.partition("\n")
    docs.append(f"{first} | ID: {r['id']}\n{rest}")
    p = r.get(price_col) if r.get(price_col) is not None else r.get("price")
    metas.append({"product_id": str(r["id"]), "id": str(r["id"]), "price": float(p or 0), "brand": r.get("brand") or "", "category": r.get("category") or ""})
    ids.append(str(r["id"]))
print("thiếu:", len(ids))
for d in docs[:20]:
    print(" -", d.split("\n")[0][:90])
if "--dry" in sys.argv or not ids:
    raise SystemExit
clean = lambda t: re.sub(r'/\S+\.(?:png|jpg|jpeg|gif|webp)', '', re.sub(r'https?://\S+\.(?:png|jpg|jpeg|gif|webp)\S*', '', t, flags=re.I), flags=re.I)
resp = requests.post("https://openrouter.ai/api/v1/embeddings", timeout=120,
                     headers={"Authorization": f"Bearer {settings.OPENROUTER_API_KEY}"},
                     json={"model": config.embedding.active, "input": [clean(d) for d in docs], "encoding_format": "float"}).json()
vecs = [d["embedding"] for d in sorted(resp["data"], key=lambda d: d["index"])]
col.add(ids=ids, documents=docs, metadatas=metas, embeddings=vecs)
print("đã thêm, tổng:", col.count())
