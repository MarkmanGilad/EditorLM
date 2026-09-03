FROM python:3.12-slim

WORKDIR /app
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt
COPY app.py skill_store.py schedule_store.py manifest.json PROTECTION.md ./
COPY workflow ./workflow
COPY tool-guide ./tool-guide
COPY skills ./skills
COPY law ./law

USER 65532:65532
EXPOSE 8080
CMD ["python", "app.py"]
