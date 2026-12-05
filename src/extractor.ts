import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';
import { GoogleGenAI } from '@google/genai';
import { isValidDateISO, todayISO } from './db.js';

const require = createRequire(import.meta.url);
const XLSX = require('xlsx') as typeof import('xlsx');

export interface ExtractedCandidate {
  service_name: string;
  amount: number;
  billing_date: string;
  cycle: 'Monthly' | 'Quarterly' | 'Yearly' | 'Weekly' | 'Custom';
  category: string;
  method: string;
  notes: string;
}

export interface ExtractionOutput {
  processing_status: 'Extracted' | 'Needs Review' | 'Manual Entry Recommended';
  summary: string;
  items: ExtractedCandidate[];
}

function normalizeCycle(raw: unknown): ExtractedCandidate['cycle'] {
  const s = String(raw || '').toLowerCase();
  if (s.includes('year') || s.includes('annual')) return 'Yearly';
  if (s.includes('quarter')) return 'Quarterly';
  if (s.includes('week')) return 'Weekly';
  if (s.includes('custom')) return 'Custom';
  return 'Monthly';
}

function normalizeDate(raw: unknown): string {
  const s = String(raw || '').trim();
  if (isValidDateISO(s)) return s;
  const parsed = new Date(s);
  if (!Number.isNaN(parsed.getTime())) {
    return parsed.toISOString().slice(0, 10);
  }
  return todayISO();
}

function parseAmount(raw: unknown): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) return Math.abs(raw);
  const cleaned = String(raw || '').replace(/[^0-9.]/g, '');
  const num = Number(cleaned);
  return Number.isFinite(num) && num > 0 ? Number(num.toFixed(2)) : 0;
}

function inferCategory(name: string): string {
  const n = name.toLowerCase();
  if (/netflix|youtube|hotstar|disney|prime video|hulu|sony/.test(n)) return 'Entertainment';
  if (/spotify|apple music|gaana|jiosaavn/.test(n)) return 'Music';
  if (/chatgpt|openai|claude|notion|figma|slack|zoom|microsoft|adobe|canva/.test(n)) return 'AI & Productivity';
  if (/google one|icloud|dropbox|onedrive|aws|cloud/.test(n)) return 'Cloud Storage';
  if (/amazon|flipkart|swiggy|zomato/.test(n)) return 'Shopping & Video';
  return 'Software';
}

function extractRowsFromSpreadsheet(filePath: string): ExtractedCandidate[] {
  const wb = XLSX.readFile(filePath, { cellDates: true });
  const sheetName = wb.SheetNames[0];
  if (!sheetName) return [];
  const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(wb.Sheets[sheetName], { defval: '' });
  const items: ExtractedCandidate[] = [];

  for (const row of rows.slice(0, 50)) {
    const keys = Object.keys(row);
    const findCol = (patterns: RegExp) => keys.find((k) => patterns.test(k.toLowerCase()));

    const nameKey = findCol(/service|subscription|name|merchant|app|vendor|description|title/);
    const amountKey = findCol(/amount|price|cost|total|debit|charge|fee|value/);
    const dateKey = findCol(/date|billing|payment|due|renewal/);
    const cycleKey = findCol(/cycle|frequency|period|billing_cycle|interval/);
    const catKey = findCol(/category|type|group/);
    const methodKey = findCol(/method|payment_method|card|upi|mode/);

    const name = String(nameKey ? row[nameKey] : '').trim().slice(0, 80);
    const amount = parseAmount(amountKey ? row[amountKey] : 0);
    if (!name || amount <= 0) continue;

    items.push({
      service_name: name,
      amount,
      billing_date: normalizeDate(dateKey ? row[dateKey] : ''),
      cycle: normalizeCycle(cycleKey ? row[cycleKey] : 'Monthly'),
      category: String(catKey ? row[catKey] : '').trim() || inferCategory(name),
      method: String(methodKey ? row[methodKey] : '').trim() || 'Card',
      notes: 'Extracted from uploaded spreadsheet',
    });
  }
  return items;
}

function extractFromPlainText(text: string): ExtractedCandidate[] {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 3);

  const items: ExtractedCandidate[] = [];
  const knownServices = [
    'Netflix',
    'Spotify',
    'YouTube Premium',
    'Amazon Prime',
    'Google One',
    'Canva',
    'ChatGPT',
    'OpenAI',
    'Adobe',
    'Microsoft 365',
    'iCloud',
    'Hotstar',
    'Notion',
    'Figma',
  ];

  // Look for lines containing a currency amount
  const amountRegex = /(?:₹|INR|Rs\.?|\$|USD)\s*([0-9,]+(?:\.[0-9]{1,2})?)/i;
  const dateRegex = /(\d{4}-\d{2}-\d{2}|\d{2}[/-]\d{2}[/-]\d{4})/;

  for (const line of lines) {
    const amtMatch = line.match(amountRegex);
    if (!amtMatch) continue;
    const amount = parseAmount(amtMatch[1]);
    if (amount <= 0) continue;

    let serviceName = knownServices.find((s) => line.toLowerCase().includes(s.toLowerCase())) || '';
    if (!serviceName) {
      const stripped = line
        .replace(amountRegex, '')
        .replace(dateRegex, '')
        .replace(/[^a-zA-Z0-9\s.&-]/g, ' ')
        .trim();
      serviceName = stripped.split(/\s+/).slice(0, 3).join(' ').slice(0, 60);
    }
    if (!serviceName) continue;

    const dateMatch = line.match(dateRegex);
    items.push({
      service_name: serviceName,
      amount,
      billing_date: dateMatch ? normalizeDate(dateMatch[1]) : todayISO(),
      cycle: normalizeCycle(line),
      category: inferCategory(serviceName),
      method: /upi/i.test(line) ? 'UPI' : /card|visa|mastercard/i.test(line) ? 'Card' : 'Other',
      notes: 'Extracted from document text',
    });
    if (items.length >= 25) break;
  }

  return items;
}

async function extractWithAI(params: {
  text?: string;
  imageBase64?: string;
  mimeType?: string;
}): Promise<ExtractedCandidate[] | null> {
  const groqKey = (process.env.GROQ_API_KEY || '').trim();
  const geminiKey = (process.env.GEMINI_API_KEY || '').trim();

  const instruction =
    'Extract subscription or payment items from this document. Return ONLY a JSON array of objects with fields: service_name (string), amount (number), billing_date (YYYY-MM-DD), cycle ("Monthly"|"Quarterly"|"Yearly"|"Weekly"), category (string), method ("UPI"|"Card"|"Other"), notes (string). If nothing is clearly present, return []. Do not invent amounts.';

  if (params.text && groqKey) {
    try {
      const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${groqKey}`,
        },
        body: JSON.stringify({
          model: process.env.GROQ_MODEL || 'llama-3.3-70b-versatile',
          temperature: 0.1,
          messages: [
            { role: 'system', content: instruction },
            { role: 'user', content: params.text.slice(0, 8000) },
          ],
        }),
      });
      if (res.ok) {
        const json = (await res.json()) as { choices?: { message?: { content?: string } }[] };
        const raw = json.choices?.[0]?.message?.content || '';
        const match = raw.match(/\[[\s\S]*\]/);
        if (match) {
          const parsed = JSON.parse(match[0]) as Record<string, unknown>[];
          return parsed
            .filter((x) => x.service_name && Number(x.amount) > 0)
            .map((x) => ({
              service_name: String(x.service_name).slice(0, 80),
              amount: parseAmount(x.amount),
              billing_date: normalizeDate(x.billing_date),
              cycle: normalizeCycle(x.cycle),
              category: String(x.category || inferCategory(String(x.service_name))).slice(0, 50),
              method: String(x.method || 'Other').slice(0, 20),
              notes: String(x.notes || 'Extracted via Groq AI').slice(0, 200),
            }));
        }
      }
    } catch {
      // Fallback gracefully
    }
  }

  if (geminiKey && geminiKey !== 'MY_GEMINI_API_KEY') {
    try {
      const ai = new GoogleGenAI({ apiKey: geminiKey });
      const contents: unknown[] = [instruction];
      if (params.imageBase64 && params.mimeType) {
        contents.push({
          inlineData: {
            data: params.imageBase64,
            mimeType: params.mimeType,
          },
        });
      } else if (params.text) {
        contents.push(params.text.slice(0, 8000));
      }
      const resp = await ai.models.generateContent({
        model: 'gemini-2.5-flash',
        contents: contents as unknown as string,
      });
      const raw = resp.text || '';
      const match = raw.match(/\[[\s\S]*\]/);
      if (match) {
        const parsed = JSON.parse(match[0]) as Record<string, unknown>[];
        return parsed
          .filter((x) => x.service_name && Number(x.amount) > 0)
          .map((x) => ({
            service_name: String(x.service_name).slice(0, 80),
            amount: parseAmount(x.amount),
            billing_date: normalizeDate(x.billing_date),
            cycle: normalizeCycle(x.cycle),
            category: String(x.category || inferCategory(String(x.service_name))).slice(0, 50),
            method: String(x.method || 'Other').slice(0, 20),
            notes: String(x.notes || 'Extracted via Document AI').slice(0, 200),
          }));
      }
    } catch {
      // Fallback gracefully
    }
  }

  return null;
}

export async function extractDocumentData(
  filePath: string,
  ext: string,
  mimeType: string
): Promise<ExtractionOutput> {
  const lower = ext.toLowerCase();

  if (lower === '.csv' || lower === '.xlsx') {
    try {
      const items = extractRowsFromSpreadsheet(filePath);
      return {
        processing_status: items.length > 0 ? 'Extracted' : 'Needs Review',
        summary:
          items.length > 0
            ? `Parsed ${items.length} structured item(s) from ${path.basename(filePath)}. Review before saving.`
            : 'Spreadsheet parsed, but no rows matched service name and positive amount columns.',
        items,
      };
    } catch {
      return {
        processing_status: 'Manual Entry Recommended',
        summary: 'Could not read structured columns from this spreadsheet.',
        items: [],
      };
    }
  }

  if (lower === '.pdf') {
    try {
      const pdfParse = require('pdf-parse/lib/pdf-parse.js') as (buf: Buffer) => Promise<{ text: string }>;
      const buf = fs.readFileSync(filePath);
      const parsed = await pdfParse(buf);
      const text = (parsed.text || '').trim();
      if (!text) {
        return {
          processing_status: 'Needs Review',
          summary: 'PDF contains no selectable text (it may be a scanned document). You can add items manually in the confirmation modal.',
          items: [],
        };
      }
      let items = extractFromPlainText(text);
      if (items.length === 0) {
        const aiItems = await extractWithAI({ text });
        if (aiItems && aiItems.length > 0) items = aiItems;
      }
      return {
        processing_status: items.length > 0 ? 'Extracted' : 'Needs Review',
        summary:
          items.length > 0
            ? `Extracted ${items.length} candidate item(s) from PDF text. Verify details before saving.`
            : 'Read PDF text, but no clear subscription billing lines were matched automatically.',
        items,
      };
    } catch {
      return {
        processing_status: 'Manual Entry Recommended',
        summary: 'PDF stored securely; automatic text extraction could not parse this PDF structure.',
        items: [],
      };
    }
  }

  if (lower === '.png' || lower === '.jpg' || lower === '.jpeg') {
    try {
      const buf = fs.readFileSync(filePath);
      const aiItems = await extractWithAI({
        imageBase64: buf.toString('base64'),
        mimeType,
      });
      if (aiItems && aiItems.length > 0) {
        return {
          processing_status: 'Extracted',
          summary: `Extracted ${aiItems.length} item(s) from receipt image. Please verify values before saving.`,
          items: aiItems,
        };
      }
      return {
        processing_status: 'Manual Entry Recommended',
        summary: 'Image stored securely. OCR extraction requires a configured vision AI key or manual confirmation entry.',
        items: [],
      };
    } catch {
      return {
        processing_status: 'Manual Entry Recommended',
        summary: 'Image stored securely. Enter bill details in the confirmation form to save.',
        items: [],
      };
    }
  }

  return {
    processing_status: 'Needs Review',
    summary: 'File stored securely.',
    items: [],
  };
}
