# AutoGuard — Smart Subscription & Auto-Pay Tracker

AutoGuard is a full-stack subscription management, auto-pay reminder, document extraction, and AI spending analytics web application built with HTML5, CSS3, Vanilla JavaScript, Three.js, Chart.js, Python Flask, SQLite, and the Groq Llama API.

## Features

- **Landing Experience**: Three.js interactive 3D subscription vault visualization with mouse-responsive parallax, reduced-motion support, and CSS fallback.
- **Subscription Lifecycle Management**: Full CRUD (Add, Edit, Search, Filter by Category/Status, Mark Paid, Cancel, Archive, Renew, Delete) persisted in SQLite.
- **In-App Reminder System**: Tracks overdue payments, due today, due in 3 days, and due in 7 days, with "Mark Read" and "Mark Paid" actions.
- **Document Upload & Confirmation**: Supports PDF, CSV, XLSX, PNG, JPG, and JPEG up to 10 MB with safe storage and a confirmation modal before saving anything.
- **Three Specialized AI Agents**:
  1. Subscription Monitoring Agent
  2. Spending Analysis Agent
  3. Financial Recommendation Agent
- **AI Financial Chatbot**: Powered by Groq Llama via the Flask backend using live SQLite context, with a grounded local data fallback when no API key is configured.
- **5 Interactive Chart.js Analytics Views**: Monthly actual spending, yearly actual spending, subscription-wise breakdown, category-wise breakdown, and monthly vs. yearly estimates.

## Folder Structure

```text
autoguard/
├── app.py
├── database.py
├── chatbot.py
├── requirements.txt
├── .env.example
├── .gitignore
├── README.md
├── agents/
│   ├── __init__.py
│   ├── monitoring_agent.py
│   ├── spending_agent.py
│   └── recommendation_agent.py
├── templates/
│   └── index.html
├── static/
│   ├── style.css
│   ├── app.js
│   ├── three-hero.js
│   └── charts.js
├── uploads/
└── instance/
    └── autoguard.db
```

## Setup Instructions (Windows Command Prompt)

1. Install Python 3.10 or newer from [python.org](https://www.python.org/downloads/).
2. Open Command Prompt in the `autoguard` directory and create a virtual environment:

```bat
python -m venv venv
venv\Scripts\activate
pip install -r requirements.txt
```

3. Copy `.env.example` to `.env` and add your Groq API key:

```bat
copy .env.example .env
```

Edit `.env`:

```env
GROQ_API_KEY=gsk_your_actual_key_here
GROQ_MODEL=llama-3.3-70b-versatile
```

4. Run the Flask server:

```bat
python app.py
```

5. Open your browser to:

```text
http://127.0.0.1:5000
```

## Setup Instructions (macOS / Linux)

```bash
python3 -m venv venv
source venv/bin/activate
pip install -r requirements.txt
cp .env.example .env
python app.py
```

## Database & File Storage

- SQLite database is automatically created and seeded on first boot at `instance/autoguard.db`.
- Uploaded documents are stored inside `uploads/` using randomized filenames and served only via the authorized `/api/files/<id>/download` endpoint with `X-Content-Type-Options: nosniff`.

## Known Limitations

- AutoGuard manages subscription and payment tracking records locally; it does not initiate real bank auto-debits or cancel external merchant mandates.
- Image receipts (PNG/JPG) are stored securely and opened in the confirmation modal for manual entry unless an OCR service is added.
- Historical monthly and yearly spending charts reflect only actual logged payments (`Mark Paid`, manual payment logs, or confirmed bill imports) and display an empty state until payments are recorded.
