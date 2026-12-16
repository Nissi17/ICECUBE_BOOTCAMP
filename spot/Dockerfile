FROM node:20-bookworm-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 python3-pip python3-venv tesseract-ocr \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev

COPY SmartDataExtractor/requirements.txt ./SmartDataExtractor/requirements.txt
RUN python3 -m venv /opt/venv \
    && /opt/venv/bin/pip install --no-cache-dir -r SmartDataExtractor/requirements.txt

ENV PYTHON_BIN=/opt/venv/bin/python
ENV NODE_ENV=production

COPY . .

EXPOSE 3000

CMD ["npm", "start"]
