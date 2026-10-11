FROM python:3.12-slim

WORKDIR /app
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt
ENV TIKTOKEN_CACHE_DIR=/app/tokenizer-cache
RUN python -c "import tiktoken; tiktoken.get_encoding('o200k_base')"
COPY app.py agent_hosts.py skill_store.py schedule_store.py managed_usage.py manifest.json PROTECTION.md ./
COPY capability_store.py capability_routes.py ./
COPY capability_resolution.py ./
COPY capability_assets.py ./
COPY workflow ./workflow
COPY shared-references ./shared-references
COPY skills ./skills
COPY law ./law
COPY capability-releases ./capability-releases
ENV EDITORLM_CAPABILITY_ASSET_ROOT=/app/capability-releases
RUN chmod -R a-w /app/capability-releases

USER 65532:65532
EXPOSE 8080
CMD ["python", "app.py"]
