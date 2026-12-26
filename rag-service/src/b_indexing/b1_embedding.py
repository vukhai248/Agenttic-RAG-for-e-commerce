import math
import re
import threading
import time
from typing import List, Optional

import requests


def _l2_normalize(vec: List[float]) -> List[float]:
    norm = math.sqrt(sum(v * v for v in vec))
    return [v / norm for v in vec] if norm > 0 else vec


class EmbeddingService:
    """Dịch vụ tạo vector embedding hỗ trợ Google Gemini Embedding (xoay vòng nhiều API key)
    và tương thích ngược với OpenRouter API."""

    def __init__(self, api_key: str = None, model: str = None, config=None, settings=None,
                 provider: str = None, dimensions: int = None):
        if settings is None:
            from configs.setting import settings as global_settings
            settings = global_settings
        self.settings = settings
        self._lock = threading.Lock()
        self._key_index = 0

        # Chọn model
        if model:
            self.model = model
        elif config and hasattr(config, "embedding") and hasattr(config.embedding, "active"):
            self.model = config.embedding.active
        elif config and hasattr(config, "embedding_model"):
            self.model = config.embedding_model
        else:
            self.model = "gemini-embedding-2"

        # Chọn provider
        if provider:
            self.provider = provider.lower()
        elif model:
            self.provider = "google" if "gemini" in self.model.lower() else "openrouter"
        elif config and hasattr(config, "embedding") and getattr(config.embedding, "provider", None):
            self.provider = str(config.embedding.provider).lower()
        else:
            self.provider = "google" if "gemini" in self.model.lower() else "openrouter"

        # Số chiều vector (MRL với Gemini Embedding 2)
        if dimensions is not None:
            self.dimensions = int(dimensions)
        elif config and hasattr(config, "embedding") and getattr(config.embedding, "dimensions", None):
            self.dimensions = int(config.embedding.dimensions)
        else:
            self.dimensions = 2048

        # Thu thập danh sách API key (truyền tay -> đơn key; không thì router toàn bộ key trong settings)
        if api_key:
            self._keys = [api_key]
        elif self.provider == "google":
            self._keys = self._collect_keys("GEMINI_API_KEY", "GEMINI_API_KEYS")
        else:
            self._keys = self._collect_keys("OPENROUTER_API_KEY", "OPENROUTER_API_KEYS")

        if not self._keys or any("your-" in k for k in self._keys[:1]):
            env_name = "GEMINI_API_KEY" if self.provider == "google" else "OPENROUTER_API_KEY"
            raise ValueError(f"Vui lòng điền {env_name} thật vào file .env!")

        self.api_key = self._keys[0]
        if self.provider == "google":
            model_id = self.model if self.model.startswith("models/") else f"models/{self.model}"
            self._model_id = model_id
            self.url = f"https://generativelanguage.googleapis.com/v1beta/{model_id}:embedContent"
            self.batch_url = f"https://generativelanguage.googleapis.com/v1beta/{model_id}:batchEmbedContents"
        else:
            self._model_id = self.model
            self.url = "https://openrouter.ai/api/v1/embeddings"
            self.batch_url = self.url

    def _collect_keys(self, base_name: str, list_name: str) -> List[str]:
        """Gom key chính + các key _1.._20 không trùng lặp, giữ nguyên thứ tự."""
        keys: List[str] = []
        extra_list = getattr(self.settings, list_name, None)
        if isinstance(extra_list, list):
            for k in extra_list:
                if k and isinstance(k, str) and not k.startswith("your-") and k not in keys:
                    keys.append(k.strip())
        main_key = getattr(self.settings, base_name, None)
        if main_key and isinstance(main_key, str) and not main_key.startswith("your-") and main_key.strip() not in keys:
            keys.append(main_key.strip())
        for i in range(1, 21):
            k = getattr(self.settings, f"{base_name}_{i}", None)
            if k and isinstance(k, str) and not k.startswith("your-") and k.strip() not in keys:
                keys.append(k.strip())
        return keys

    def _next_key(self) -> tuple[int, str]:
        """Chọn key kế tiếp theo round-robin (an toàn đa luồng)."""
        with self._lock:
            idx = self._key_index % len(self._keys)
            key = self._keys[idx]
            self._key_index = (idx + 1) % len(self._keys)
            self.api_key = key
            return idx, key

    def clean_image_urls(self, text: str) -> str:
        """Loại bỏ các đường dẫn URL hình ảnh tuyệt đối/tương đối để tránh API hiểu nhầm."""
        if not text:
            return ""
        text = re.sub(r'https?://\S+\.(?:png|jpg|jpeg|gif|webp)\S*', '', text, flags=re.IGNORECASE)
        text = re.sub(r'/\S+\.(?:png|jpg|jpeg|gif|webp)', '', text, flags=re.IGNORECASE)
        return text

    def _request_with_router(self, url: str, payload_builder, parse_fn,
                             timeout: int = 20, max_cycles: int = 3):
        """Gọi API với router xoay vòng qua toàn bộ key; tự đổi key khi gặp 429/401/403/5xx/timeout."""
        n_keys = len(self._keys)
        last_error: Optional[str] = None
        for cycle in range(max_cycles):
            bad_keys_in_cycle = 0
            for _ in range(n_keys):
                idx, key = self._next_key()
                try:
                    req_url, headers, body = payload_builder(url, key)
                    response = requests.post(req_url, headers=headers, json=body, timeout=timeout)
                    status = response.status_code
                    try:
                        data = response.json()
                    except ValueError:
                        data = {"error": response.text[:200]}

                    if status == 200:
                        parsed = parse_fn(data)
                        if parsed is not None:
                            return parsed
                        last_error = f"Key {idx + 1}/{n_keys}: phản hồi thiếu vector ({str(data)[:160]})"
                    elif status in (401, 403):
                        bad_keys_in_cycle += 1
                        last_error = f"Key {idx + 1}/{n_keys}: HTTP {status} (key lỗi/không có quyền)"
                        print(f"   Embedding key {idx + 1}/{n_keys} lỗi HTTP {status} → đổi key kế tiếp...")
                    elif status == 429:
                        last_error = f"Key {idx + 1}/{n_keys}: HTTP 429 (chạm giới hạn tốc độ)"
                        print(f"   Embedding key {idx + 1}/{n_keys} bị HTTP 429 → xoay key kế tiếp...")
                    else:
                        err_msg = str(data.get("error", data))[:180]
                        last_error = f"Key {idx + 1}/{n_keys}: HTTP {status} ({err_msg})"
                        print(f"   Embedding key {idx + 1}/{n_keys} lỗi HTTP {status}: {err_msg} → đổi key...")
                except requests.RequestException as e:
                    last_error = f"Key {idx + 1}/{n_keys}: {type(e).__name__}: {e}"
                    print(f"   Embedding key {idx + 1}/{n_keys} lỗi kết nối ({type(e).__name__}) → đổi key...")

            if bad_keys_in_cycle >= n_keys:
                break
            if cycle + 1 < max_cycles:
                wait_s = min(60, 5 * (cycle + 1))
                print(f"   Toàn bộ {n_keys} key tạm quá tải/lỗi ở vòng {cycle + 1}/{max_cycles} → chờ {wait_s}s...")
                time.sleep(wait_s)

        raise ValueError(f"Không thể lấy embedding sau {max_cycles} vòng x {n_keys} key! Lỗi cuối: {last_error}")

    def get_embedding(self, text: str, max_retries: int = 3, timeout: int = 20,
                      task_type: str = "RETRIEVAL_QUERY") -> List[float]:
        """Tạo 1 vector embedding cho câu truy vấn (xoay vòng API key tự động)."""
        cleaned_text = self.clean_image_urls(text)
        if self.provider == "google":
            def build(url, key):
                body = {
                    "model": self._model_id,
                    "content": {"parts": [{"text": cleaned_text}]},
                    "outputDimensionality": self.dimensions,
                }
                if task_type:
                    body["taskType"] = task_type
                return url, {"Content-Type": "application/json", "x-goog-api-key": key}, body

            def parse(data):
                emb = data.get("embedding", {}).get("values")
                return _l2_normalize(emb) if emb else None

            return self._request_with_router(self.url, build, parse, timeout=timeout, max_cycles=max_retries)

        # Nhánh tương thích OpenRouter
        def build_or(url, key):
            return (
                url,
                {"Authorization": f"Bearer {key}", "Content-Type": "application/json"},
                {"model": self.model, "input": cleaned_text, "encoding_format": "float"},
            )

        def parse_or(data):
            items = data.get("data")
            return items[0]["embedding"] if items else None

        return self._request_with_router(self.url, build_or, parse_or, timeout=timeout, max_cycles=max_retries)

    def get_embeddings_batch(self, texts: List[str], task_type: str = "RETRIEVAL_DOCUMENT",
                             timeout: int = 60, max_cycles: int = 5) -> List[List[float]]:
        """Tạo vector hàng loạt qua batchEmbedContents (Gemini) hoặc input list (OpenRouter)."""
        if not texts:
            return []
        cleaned = [self.clean_image_urls(t) for t in texts]

        if self.provider == "google":
            def build(url, key):
                reqs = []
                for t in cleaned:
                    item = {
                        "model": self._model_id,
                        "content": {"parts": [{"text": t}]},
                        "outputDimensionality": self.dimensions,
                    }
                    if task_type:
                        item["taskType"] = task_type
                    reqs.append(item)
                return url, {"Content-Type": "application/json", "x-goog-api-key": key}, {"requests": reqs}

            def parse(data):
                embs = data.get("embeddings")
                if not embs or len(embs) != len(cleaned):
                    return None
                return [_l2_normalize(e["values"]) for e in embs]

            return self._request_with_router(self.batch_url, build, parse, timeout=timeout, max_cycles=max_cycles)

        def build_or(url, key):
            return (
                url,
                {"Authorization": f"Bearer {key}", "Content-Type": "application/json"},
                {"model": self.model, "input": cleaned, "encoding_format": "float"},
            )

        def parse_or(data):
            items = data.get("data")
            if not items or len(items) != len(cleaned):
                return None
            return [d["embedding"] for d in sorted(items, key=lambda d: d["index"])]

        return self._request_with_router(self.batch_url, build_or, parse_or, timeout=timeout, max_cycles=max_cycles)
