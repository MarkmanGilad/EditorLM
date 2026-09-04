FROM python:3.12-slim

WORKDIR /app
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt
COPY app.py skill_store.py schedule_store.py manifest.json PROTECTION.md ./
COPY capability_store.py capability_routes.py ./
COPY capability_resolution.py ./
COPY capability_assets.py ./
COPY workflow ./workflow
COPY tool-guide ./tool-guide
COPY skills ./skills
COPY law ./law
COPY capability-releases ./capability-releases
ENV EDITORLM_CAPABILITY_ASSET_ROOT=/app/capability-releases
RUN chmod -R a-w /app/capability-releases

USER 65532:65532
EXPOSE 8080
CMD ["python", "app.py"]
