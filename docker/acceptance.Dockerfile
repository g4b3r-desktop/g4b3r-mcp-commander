FROM python:3.13-slim

WORKDIR /workspace
COPY requirements-acceptance.txt /tmp/requirements-acceptance.txt
RUN python -m pip install --no-cache-dir -r /tmp/requirements-acceptance.txt

CMD ["sleep", "infinity"]
