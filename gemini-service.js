/**
 * Campus Manager - Google Gemini API Service (Multimodal & Structured JSON)
 * Uses gemini-2.5-flash by default with strict responseSchema enforcement.
 */
(function (global) {
  'use strict';

  const DEFAULT_MODEL = 'gemini-3.5-flash-lite';
  const FALLBACK_MODELS = ['gemini-3.5-flash-lite', 'gemini-3.5-flash', 'gemini-2.5-flash-lite'];
  const REQUEST_TIMEOUT_MS = 60000;
  const API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

  const RESPONSE_SCHEMAS = {
    attendance: {
      type: 'OBJECT',
      properties: {
        records: {
          type: 'ARRAY',
          items: {
            type: 'OBJECT',
            properties: {
              subjectName: { type: 'STRING' },
              subjectCode: { type: 'STRING' },
              totalClasses: { type: 'INTEGER' },
              attendedClasses: { type: 'INTEGER' }
            },
            required: ['subjectName', 'totalClasses', 'attendedClasses']
          }
        }
      },
      required: ['records']
    },

    timetable: {
      type: 'OBJECT',
      properties: {
        records: {
          type: 'ARRAY',
          items: {
            type: 'OBJECT',
            properties: {
              day: {
                type: 'STRING',
                enum: [
                  'Monday',
                  'Tuesday',
                  'Wednesday',
                  'Thursday',
                  'Friday',
                  'Saturday',
                  'Sunday'
                ]
              },
              startTime: { type: 'STRING' },
              endTime: { type: 'STRING' },
              subjectName: { type: 'STRING' },
              room: { type: 'STRING' },
              classType: { type: 'STRING' }
            },
            required: ['day', 'startTime', 'endTime', 'subjectName']
          }
        }
      },
      required: ['records']
    },

    syllabus: {
      type: 'OBJECT',
      properties: {
        records: {
          type: 'ARRAY',
          items: {
            type: 'OBJECT',
            properties: {
              subjectName: { type: 'STRING' },
              unitTitle: { type: 'STRING' },
              topics: {
                type: 'ARRAY',
                items: { type: 'STRING' }
              },
              excludedTopics: {
                type: 'ARRAY',
                items: { type: 'STRING' }
              }
            },
            required: ['subjectName', 'unitTitle', 'topics', 'excludedTopics']
          }
        }
      },
      required: ['records']
    },

    exams: {
      type: 'OBJECT',
      properties: {
        records: {
          type: 'ARRAY',
          items: {
            type: 'OBJECT',
            properties: {
              examDate: { type: 'STRING' },
              examTime: { type: 'STRING' },
              subjectName: { type: 'STRING' },
              examType: { type: 'STRING' }
            },
            required: ['examDate', 'subjectName', 'examType']
          }
        }
      },
      required: ['records']
    },

    studyPlan: {
      type: 'OBJECT',
      properties: {
        summaryNote: { type: 'STRING' },
        tasks: {
          type: 'ARRAY',
          items: {
            type: 'OBJECT',
            properties: {
              title: { type: 'STRING' },
              timeSlot: { type: 'STRING' },
              priority: {
                type: 'STRING',
                enum: ['High - Exam Soon', 'Medium - Low Attendance', 'Revision']
              },
              subjectName: { type: 'STRING' },
              notes: { type: 'STRING' }
            },
            required: ['title', 'timeSlot', 'priority', 'subjectName']
          }
        }
      },
      required: ['summaryNote', 'tasks']
    }
  };

  const EXTRACTION_PROMPTS = {
    attendance: [
      'You are an academic data parser. Extract every subject attendance entry from this document.',
      'Return JSON matching the schema with a "records" array.',
      'For each subject provide:',
      '- subjectName: full clean name of the subject',
      '- subjectCode: course/subject code if present, otherwise ""',
      '- totalClasses: integer total classes held/conducted',
      '- attendedClasses: integer classes attended/present (include duty leave if counted as attended).',
      'Do not invent rows. Ensure attendedClasses <= totalClasses when possible.'
    ].join('\n'),

    timetable: [
      'You are an academic timetable parser. Extract every scheduled class slot from this weekly timetable.',
      'Return JSON matching the schema with a "records" array.',
      'For each slot provide:',
      '- day: full day name (Monday, Tuesday, Wednesday, Thursday, Friday, Saturday, or Sunday)',
      '- startTime: 24-hour HH:MM format (e.g., "09:00", "14:30")',
      '- endTime: 24-hour HH:MM format (e.g., "10:00", "15:30")',
      '- subjectName: clean subject name (expand obvious abbreviations only if shown in legend, else keep clear)',
      '- room: classroom/lab number if shown, else ""',
      '- classType: e.g., "Lecture", "Lab", "Tutorial", or "Seminar".',
      'Expand multi-hour blocks accurately with exact startTime and endTime.'
    ].join('\n'),

    syllabus: [
      'You are a university syllabus parser. Extract unit-wise syllabus topics per subject.',
      'CRITICAL RULE: Strictly identify any topics marked as excluded, omitted, deleted, "not in syllabus", "self-study excluded", or crossed out.',
      'Place active included topics in "topics" and excluded/omitted topics ONLY in "excludedTopics". Never include an excluded topic inside "topics".',
      'Return JSON matching the schema with a "records" array.',
      'For each unit provide:',
      '- subjectName: subject/course name',
      '- unitTitle: e.g., "Unit 1: Process Management"',
      '- topics: array of active topic strings to study',
      '- excludedTopics: array of omitted/excluded topic strings (empty array [] if none).'
    ].join('\n'),

    exams: [
      'You are an exam date sheet parser. Extract all scheduled exams from this document.',
      'Return JSON matching the schema with a "records" array.',
      'For each exam provide:',
      '- examDate: date formatted strictly as YYYY-MM-DD (if year is missing, infer the nearest upcoming academic year 2026)',
      '- examTime: time range or start time string (e.g., "09:30 AM - 12:30 PM")',
      '- subjectName: clean subject name',
      '- examType: e.g., "Mid-Term", "End-Term", "Practical", or "Quiz".'
    ].join('\n')
  };

  function getFileExtension(fileName) {
    const parts = String(fileName || '').toLowerCase().split('.');
    return parts.length > 1 ? parts.pop() : '';
  }

  function isTextDocument(file) {
    const ext = getFileExtension(file.name);
    const mime = (file.type || '').toLowerCase();
    return (
      ext === 'csv' ||
      ext === 'txt' ||
      mime === 'text/csv' ||
      mime === 'text/plain' ||
      mime === 'application/vnd.ms-excel'
    );
  }

  function resolveMimeType(file) {
    if (file.type && file.type.trim() !== '') {
      return file.type;
    }
    const ext = getFileExtension(file.name);
    const map = {
      pdf: 'application/pdf',
      png: 'image/png',
      jpg: 'image/jpeg',
      jpeg: 'image/jpeg',
      webp: 'image/webp',
      gif: 'image/gif',
      csv: 'text/csv',
      txt: 'text/plain'
    };
    return map[ext] || 'application/octet-stream';
  }

  function fileToBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = String(reader.result || '');
        const commaIndex = result.indexOf(',');
        const base64Data = commaIndex >= 0 ? result.slice(commaIndex + 1) : result;
        resolve({
          mimeType: resolveMimeType(file),
          data: base64Data
        });
      };
      reader.onerror = () => reject(new Error('Failed to read file as base64.'));
      reader.readAsDataURL(file);
    });
  }

  function readTextFile(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('Failed to read text/CSV file.'));
      reader.readAsText(file);
    });
  }

  function parseJsonResponse(rawText) {
    const cleaned = String(rawText || '')
      .trim()
      .replace(/^```json\s*/i, '')
      .replace(/^```\s*/i, '')
      .replace(/\s*```$/, '')
      .trim();
    return JSON.parse(cleaned);
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function shouldRetryOrFallback(status, message) {
    const msg = String(message || '').toLowerCase();
    return (
      status === 404 ||
      status === 429 ||
      status === 500 ||
      status === 502 ||
      status === 503 ||
      status === 504 ||
      msg.includes('high demand') ||
      msg.includes('overloaded') ||
      msg.includes('temporarily') ||
      msg.includes('try again') ||
      msg.includes('unavailable') ||
      msg.includes('resource has been exhausted') ||
      msg.includes('timed out') ||
      msg.includes('no longer available') ||
      msg.includes('not found') ||
      msg.includes('deprecated') ||
      msg.includes('not supported for generatecontent')
    );
  }

  async function requestModel({ apiKey, modelName, parts, responseSchema, temperature }) {
    const url = `${API_BASE}/${encodeURIComponent(modelName)}:generateContent?key=${encodeURIComponent(apiKey.trim())}`;
    const payload = {
      contents: [{ role: 'user', parts }],
      generationConfig: {
        temperature,
        responseMimeType: 'application/json',
        responseSchema
      }
    };

    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller
      ? setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
      : null;

    let response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller ? controller.signal : undefined
      });
    } catch (fetchErr) {
      if (fetchErr && fetchErr.name === 'AbortError') {
        const timeoutErr = new Error(`${modelName} timed out after 60s due to server load.`);
        timeoutErr.status = 504;
        throw timeoutErr;
      }
      throw fetchErr;
    } finally {
      if (timer) clearTimeout(timer);
    }

    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const apiMsg = data?.error?.message || `Gemini API returned HTTP ${response.status}`;
      const err = new Error(apiMsg);
      err.status = response.status;
      throw err;
    }

    const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!text) {
      const blockReason = data?.promptFeedback?.blockReason;
      throw new Error(
        blockReason
          ? `Gemini blocked this request (${blockReason}).`
          : 'Gemini returned an empty response.'
      );
    }

    return parseJsonResponse(text);
  }

  async function callGemini({ apiKey, model, parts, responseSchema, temperature = 0.2, onStatus = null }) {
    if (!apiKey || !apiKey.trim()) {
      throw new Error('Google Gemini API Key is missing. Add it in Settings (top-right gear icon).');
    }

    const primaryModel = (model || DEFAULT_MODEL).trim() || DEFAULT_MODEL;
    const candidates = [primaryModel, ...FALLBACK_MODELS.filter((m) => m !== primaryModel)];

    let lastError = null;
    for (let i = 0; i < candidates.length; i++) {
      const currentModel = candidates[i];
      try {
        return await requestModel({
          apiKey,
          modelName: currentModel,
          parts,
          responseSchema,
          temperature
        });
      } catch (err) {
        lastError = err;
        const canFallback = i < candidates.length - 1 && shouldRetryOrFallback(err.status, err.message);
        if (!canFallback) {
          throw err;
        }
        const nextModel = candidates[i + 1];
        if (typeof onStatus === 'function') {
          onStatus(`${currentModel} busy/unavailable — retrying with ${nextModel}...`);
        }
        await sleep(900);
      }
    }

    throw lastError || new Error('Gemini API request failed.');
  }

  async function extractDocument(docType, file, apiKey, model, onStatus = null) {
    const schema = RESPONSE_SCHEMAS[docType];
    const prompt = EXTRACTION_PROMPTS[docType];
    if (!schema || !prompt) {
      throw new Error(`Unsupported document type: ${docType}`);
    }

    const parts = [];
    if (isTextDocument(file)) {
      const textContent = await readTextFile(file);
      parts.push({
        text: `${prompt}\n\n--- FILE CONTENT (${file.name}) ---\n${textContent}`
      });
    } else {
      const { mimeType, data } = await fileToBase64(file);
      parts.push({ text: prompt });
      parts.push({
        inlineData: {
          mimeType,
          data
        }
      });
    }

    const result = await callGemini({
      apiKey,
      model,
      parts,
      responseSchema: schema,
      temperature: 0.1,
      onStatus
    });

    return Array.isArray(result.records) ? result.records : [];
  }

  async function generateStudyPlan(context, apiKey, model, onStatus = null) {
    const prompt = [
      'You are Campus Manager AI, a realistic and encouraging college study coach.',
      'Build a personalized evening post-class study plan and actionable to-do list for today.',
      '',
      'Student Context:',
      `- Today: ${context.todayName} (${context.todayDate})`,
      `- Current Time: ${context.currentTime}`,
      `- Last Class Ends Today: ${context.lastClassEndDisplay}`,
      `- Commute & Break Buffer: ${context.bufferMinutes} minutes`,
      `- Realistic Study Window Start: ${context.studyStartDisplay}`,
      `- Target Sleep Time: ${context.targetSleepDisplay}`,
      '',
      'Low Attendance Subjects (<75%):',
      JSON.stringify(context.lowAttendanceSubjects, null, 2),
      '',
      'All Attendance Summary:',
      JSON.stringify(context.attendance, null, 2),
      '',
      'Upcoming Exams:',
      JSON.stringify(context.upcomingExams, null, 2),
      '',
      'Active Syllabus Topics (STRICTLY avoid any excludedTopics):',
      JSON.stringify(context.syllabus, null, 2),
      '',
      'Instructions:',
      '1. Schedule tasks strictly between Study Window Start and Target Sleep Time, including short 10-15 min breaks or dinner if spanning dinner hours.',
      '2. Prioritize subjects with upcoming exams ("High - Exam Soon"), then low-attendance subjects that need extra focus ("Medium - Low Attendance"), then regular unit revision ("Revision").',
      '3. NEVER schedule topics listed under excludedTopics.',
      '4. Keep tasks concrete and actionable (e.g., "Solve 5 deadlock banker algorithm problems" instead of "Study OS").',
      '5. Provide 4 to 7 realistic tasks plus a brief encouraging summaryNote.'
    ].join('\n');

    const result = await callGemini({
      apiKey,
      model,
      parts: [{ text: prompt }],
      responseSchema: RESPONSE_SCHEMAS.studyPlan,
      temperature: 0.35,
      onStatus
    });

    return {
      summaryNote: result.summaryNote || 'Focused evening plan tailored to your schedule and priorities.',
      tasks: Array.isArray(result.tasks) ? result.tasks : []
    };
  }

  global.GeminiService = {
    DEFAULT_MODEL,
    RESPONSE_SCHEMAS,
    extractDocument,
    generateStudyPlan,
    fileToBase64,
    readTextFile
  };
})(window);
