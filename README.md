AutoGuard – Smart Subscription & Auto-Pay Tracker

1. Project Overview

AutoGuard is a smart subscription management and auto-pay tracking web application designed to help users manage recurring subscriptions, monitor upcoming payments, track expenses and receive financial recommendations.

The application helps users avoid missing renewal dates and understand their monthly and yearly subscription expenses.

2. Objectives

- Manage multiple subscriptions in one place.
- Track upcoming and overdue payments.
- Maintain payment history.
- Calculate monthly and yearly expenses.
- Analyze subscription spending.
- Extract information from uploaded billing documents.
- Provide AI-powered chatbot assistance.
- Suggest ways to optimize subscription expenses.

3. Technologies Used

Frontend

- HTML5
- CSS3
- JavaScript
- Chart.js
- Three.js
- Vite

Backend

- Node.js
- Express.js
- TypeScript

Database

- SQLite

AI Integration

- Google Gemini API
- Groq API
- Llama models

Document Processing

- PDF
- CSV
- XLSX
- PNG
- JPG

4. Main Features

Subscription Management

Users can add, edit, view and delete subscription details.

Payment Tracking

Records payment history and helps users monitor payment status.

Renewal Reminders

Identifies subscriptions that are due soon or overdue.

Spending Analytics

Displays monthly, yearly and category-wise subscription expenses through charts.

AI Chatbot

Allows users to ask questions about subscriptions and spending.

Document Extraction

Supports uploading billing documents to extract relevant subscription information.

Financial Recommendations

Provides suggestions to help users review and optimize subscription expenses.

5. Specialized Agents

AutoGuard contains three specialized financial agents.

1. Subscription Monitoring Agent:
   Monitors subscription renewal dates and identifies upcoming and overdue payments.

2. Spending Analysis Agent:
   Calculates subscription expenses and analyzes spending patterns.

3. Financial Recommendation Agent:
   Identifies potentially unnecessary or overlapping subscriptions and suggests possible savings.

6. Database Structure

The application uses SQLite.

Main database tables:

- subscriptions – Stores subscription information.
- payments – Stores payment records.
- uploaded_files – Stores uploaded document information.
- settings – Stores application settings.

7. API Integration

The application uses REST APIs developed with Express.js for communication between the frontend and backend.

External AI integrations include:

- Google Gemini API
- Groq API

Valid API keys must be configured through environment variables for external AI services to work.

8. Project Architecture

Frontend:
HTML, CSS and JavaScript.

Backend:
Node.js, Express.js and TypeScript.

Database:
SQLite.

Processing:
Three specialized financial agents, document extraction and AI chatbot integration.

Output:
Subscription tracking, payment reminders, spending analytics and financial recommendations.

9. Installation and Setup

Requirements

- Node.js
- npm
- Python (for the alternative Python implementation)

Main TypeScript Implementation

1. Download or clone the project.

2. Open the project folder in Visual Studio Code.

3. Install the required dependencies:
   
   npm install

4. Configure the required environment variables using the provided .env.example file.

5. Start the application using the development command configured in package.json.

Python Implementation

The project also contains an alternative Python implementation inside the autoguard folder.

It uses Flask and SQLite, with dependencies listed in requirements.txt.

10. Future Enhancements

- Real payment gateway integration.
- Bank account integration.
- Email and SMS notifications.
- Improved receipt OCR.
- Mobile application support.
- Enhanced authentication and security.
- Advanced financial recommendations.

11.Our team

- Ruhi Farha https://github.com/ruhifarha
- Abhigna Mansani https://github.com/abhignamansani-tech
- Reddy kiranmayi https://github.com/rkiranmayisai
- Vakiti Nischitha https://github.com/nischithareddy04
- 

12. Conclusion

AutoGuard provides a centralized platform for managing subscriptions and tracking recurring expenses.

By combining subscription monitoring, financial analytics, document extraction and AI assistance, the application helps users understand their spending habits and make better financial decisions.
