FROM python:3.12-slim-bookworm
WORKDIR /app
COPY requirements.lock ./
RUN pip install --no-cache-dir -r requirements.lock \
    && groupadd -g 10001 app && useradd -u 10001 -g app -M app
COPY source/server.py ./server.py
COPY source/lib/ ./lib/
COPY source/LICENSE ./UPSTREAM-LICENSE
COPY entrypoint.py ./entrypoint.py
RUN chmod -R a+rX /app
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 HTTP_HOST=0.0.0.0 PORT=8000
EXPOSE 8000
ENTRYPOINT ["python", "/app/entrypoint.py"]
