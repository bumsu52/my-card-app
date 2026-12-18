/* ==========================================================================
   내 명함관리 PWA - Hybrid Mode (Storage / API Adapter Architecture)
   - 모드 A (sheets): Google Apps Script + Google Sheets + Google Drive
     * CORS 우회: Content-Type: text/plain;charset=utf-8 로 doPost 호출
   - 모드 B (local): 브라우저 IndexedDB(MyCardAppDB) + 브라우저 직접 Gemini REST API
     * API 키는 오직 이 기기의 localStorage에만 저장 (x-goog-api-key 헤더 사용)
   - 모드 C (demo): 체험용 샘플 데이터 모드
   - 모바일 사진 최적화: HTML5 Canvas 가로 최대 1280px, JPEG 0.8 -> Base64
   ========================================================================== */

(() => {
  'use strict';

  const STORAGE_KEYS = {
    CONFIG: 'myCardApp_config_v2',
    LEGACY_CONFIG: 'myCardApp_config_v1',
    SHEETS_CACHE: 'myCardApp_cards_cache_v1',
    DEMO_CARDS: 'myCardApp_demo_cards_v1',
    LAST_SYNCED: 'myCardApp_last_synced_v1',
    THEME: 'myCardApp_theme_v1',
    PRESETS: 'myCardApp_presets_v1'
  };

  const DEFAULT_PRESETS = {
    tags: ['고객사', '파트너', '협력사', 'VIP', '네트워킹'],
    metSources: ['미팅', '전시회/컨퍼런스', '지인 소개', '세미나']
  };

  const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
  const PRESET_GEMINI_MODELS = ['gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-2.5-flash'];
  const CONFIG_SCHEMA_VERSION = 3;
  const AI_FETCH_TIMEOUT_MS = 25000;

  const IDB_NAME = 'MyCardAppDB';
  const IDB_VERSION = 1;
  const IDB_STORES = {
    CARDS: 'cards',
    IMAGES: 'images'
  };

  const IMAGE_MAX_WIDTH = 1280;
  const IMAGE_JPEG_QUALITY = 0.8;

  const AVATAR_PALETTE = [
    '#2563EB', '#0284C7', '#4F46E5', '#0D9488',
    '#2563EB', '#7C3AED', '#0369A1', '#1D4ED8'
  ];

  // 체험 모드용 샘플 명함 데이터
  const SAMPLE_CARDS = [
    {
      id: 'demo-1',
      createdAt: new Date(Date.now() - 86400000 * 1).toISOString(),
      updatedAt: new Date(Date.now() - 86400000 * 1).toISOString(),
      name: '김민준',
      company: '(주)클라우드브릿지',
      department: '엔터프라이즈 영업팀',
      title: '팀장',
      mobile: '010-4821-9032',
      phone: '02-6102-4410',
      email: 'mj.kim@cloudbridge.kr',
      address: '서울특별시 강남구 테헤란로 231, 센터필드 12층',
      handwritingMemo: '다음 주 화요일 2시 제안서 미팅',
      tags: '고객사, VIP',
      metSource: '전시회/컨퍼런스',
      memo: '클라우드 비용 최적화 솔루션 도입 검토 중. 1분기 예산 확정 예정.',
      imageFileId: '',
      imageUrl: '',
      hasLocalImage: false
    },
    {
      id: 'demo-2',
      createdAt: new Date(Date.now() - 86400000 * 3).toISOString(),
      updatedAt: new Date(Date.now() - 86400000 * 3).toISOString(),
      name: '이서연',
      company: '넥스트디자인 스튜디오',
      department: '프로덕트 디자인',
      title: '리드 디자이너',
      mobile: '010-9120-3345',
      phone: '02-338-7720',
      email: 'seoyeon@nextdesign.co.kr',
      address: '서울특별시 성동구 연무장길 45, 4층',
      handwritingMemo: '',
      tags: '파트너, 디자인',
      metSource: '지인 소개',
      memo: '모바일 앱 UI/UX 리뉴얼 협업 가능. 포트폴리오 공유 받음.',
      imageFileId: '',
      imageUrl: '',
      hasLocalImage: false
    },
    {
      id: 'demo-3',
      createdAt: new Date(Date.now() - 86400000 * 7).toISOString(),
      updatedAt: new Date(Date.now() - 86400000 * 7).toISOString(),
      name: '박도현',
      company: '한빛법률사무소',
      department: '기업자문팀',
      title: '파트너 변호사',
      mobile: '010-7754-1180',
      phone: '02-591-0900',
      email: 'dh.park@hanbitlaw.kr',
      address: '서울특별시 서초구 서초대로 301, 8층',
      handwritingMemo: '계약서 검토 직통 번호 기재됨',
      tags: '협력사, 법무',
      metSource: '세미나',
      memo: '스타트업/B2B SaaS 계약 및 개인정보보호 자문 전문.',
      imageFileId: '',
      imageUrl: '',
      hasLocalImage: false
    }
  ];

  // ==========================================================================
  // 1. IndexedDB Layer (MyCardAppDB) - 폰 단독 모드 대용량 로컬 저장소
  // ==========================================================================
  const LocalDb = {
    _dbPromise: null,

    open() {
      if (this._dbPromise) return this._dbPromise;
      this._dbPromise = new Promise((resolve, reject) => {
        if (!('indexedDB' in window)) {
          reject(new Error('이 브라우저는 IndexedDB를 지원하지 않습니다.'));
          return;
        }
        const request = indexedDB.open(IDB_NAME, IDB_VERSION);
        request.onupgradeneeded = (event) => {
          const db = event.target.result;
          if (!db.objectStoreNames.contains(IDB_STORES.CARDS)) {
            const cardStore = db.createObjectStore(IDB_STORES.CARDS, { keyPath: 'id' });
            cardStore.createIndex('createdAt', 'createdAt', { unique: false });
          }
          if (!db.objectStoreNames.contains(IDB_STORES.IMAGES)) {
            db.createObjectStore(IDB_STORES.IMAGES, { keyPath: 'cardId' });
          }
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => {
          this._dbPromise = null;
          reject(request.error || new Error('IndexedDB 열기 실패'));
        };
      });
      return this._dbPromise;
    },

    async getAllCards() {
      const db = await this.open();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(IDB_STORES.CARDS, 'readonly');
        const req = tx.objectStore(IDB_STORES.CARDS).getAll();
        req.onsuccess = () => {
          const list = Array.isArray(req.result) ? req.result : [];
          list.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
          resolve(list);
        };
        req.onerror = () => reject(req.error);
      });
    },

    async getCard(id) {
      const db = await this.open();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(IDB_STORES.CARDS, 'readonly');
        const req = tx.objectStore(IDB_STORES.CARDS).get(id);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error);
      });
    },

    async saveCardWithOptionalImage(card, imageDataUrl) {
      const db = await this.open();
      return new Promise((resolve, reject) => {
        const tx = db.transaction([IDB_STORES.CARDS, IDB_STORES.IMAGES], 'readwrite');
        tx.objectStore(IDB_STORES.CARDS).put(card);
        if (imageDataUrl) {
          tx.objectStore(IDB_STORES.IMAGES).put({
            cardId: card.id,
            dataUrl: imageDataUrl,
            mimeType: 'image/jpeg',
            updatedAt: card.updatedAt
          });
        }
        tx.oncomplete = () => resolve(card);
        tx.onerror = () => reject(tx.error || new Error('IndexedDB 저장 실패'));
      });
    },

    async deleteCard(id) {
      const db = await this.open();
      return new Promise((resolve, reject) => {
        const tx = db.transaction([IDB_STORES.CARDS, IDB_STORES.IMAGES], 'readwrite');
        tx.objectStore(IDB_STORES.CARDS).delete(id);
        tx.objectStore(IDB_STORES.IMAGES).delete(id);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error || new Error('IndexedDB 삭제 실패'));
      });
    },

    async getImageDataUrl(cardId) {
      const db = await this.open();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(IDB_STORES.IMAGES, 'readonly');
        const req = tx.objectStore(IDB_STORES.IMAGES).get(cardId);
        req.onsuccess = () => resolve(req.result ? req.result.dataUrl : null);
        req.onerror = () => reject(req.error);
      });
    },

    async exportAllWithImages() {
      const db = await this.open();
      const [cards, images] = await Promise.all([
        new Promise((resolve, reject) => {
          const tx = db.transaction(IDB_STORES.CARDS, 'readonly');
          const req = tx.objectStore(IDB_STORES.CARDS).getAll();
          req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
          req.onerror = () => reject(req.error);
        }),
        new Promise((resolve, reject) => {
          const tx = db.transaction(IDB_STORES.IMAGES, 'readonly');
          const req = tx.objectStore(IDB_STORES.IMAGES).getAll();
          req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
          req.onerror = () => reject(req.error);
        })
      ]);

      const imgMap = new Map(images.map((img) => [img.cardId, img.dataUrl]));
      return cards
        .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
        .map((card) => ({
          ...card,
          imageDataUrl: imgMap.get(card.id) || ''
        }));
    },

    async mergeBackupCards(backupCards) {
      const existingCards = await this.getAllCards();
      const existingIds = new Set(existingCards.map((c) => c.id));
      const db = await this.open();

      let added = 0;
      let updated = 0;

      return new Promise((resolve, reject) => {
        const tx = db.transaction([IDB_STORES.CARDS, IDB_STORES.IMAGES], 'readwrite');
        const cardStore = tx.objectStore(IDB_STORES.CARDS);
        const imageStore = tx.objectStore(IDB_STORES.IMAGES);

        backupCards.forEach((raw) => {
          if (!raw || typeof raw !== 'object') return;
          const now = new Date().toISOString();
          const id = String(raw.id || '').trim() || generateId();
          const imageDataUrl = typeof raw.imageDataUrl === 'string' && raw.imageDataUrl.startsWith('data:image/')
            ? raw.imageDataUrl
            : '';

          const cleanCard = {
            id,
            createdAt: raw.createdAt || now,
            updatedAt: raw.updatedAt || now,
            name: String(raw.name || '').trim() || '(이름 없음)',
            company: String(raw.company || '').trim(),
            department: String(raw.department || '').trim(),
            title: String(raw.title || raw.position || '').trim(),
            mobile: String(raw.mobile || '').trim(),
            phone: String(raw.phone || '').trim(),
            email: String(raw.email || '').trim(),
            address: String(raw.address || '').trim(),
            handwritingMemo: String(raw.handwritingMemo || '').trim(),
            tags: String(raw.tags || '').trim(),
            metSource: String(raw.metSource || '').trim(),
            memo: String(raw.memo || '').trim(),
            imageFileId: String(raw.imageFileId || '').trim(),
            imageUrl: String(raw.imageUrl || '').trim(),
            hasLocalImage: Boolean(imageDataUrl || raw.hasLocalImage)
          };

          if (existingIds.has(id)) {
            updated++;
          } else {
            added++;
            existingIds.add(id);
          }

          cardStore.put(cleanCard);
          if (imageDataUrl) {
            imageStore.put({
              cardId: id,
              dataUrl: imageDataUrl,
              mimeType: 'image/jpeg',
              updatedAt: cleanCard.updatedAt
            });
          }
        });

        tx.oncomplete = () => resolve({ total: added + updated, added, updated });
        tx.onerror = () => reject(tx.error || new Error('백업 병합 복원 중 오류가 발생했습니다.'));
      });
    }
  };

  // ==========================================================================
  // 1.5. Network Timeout & Gemini 3 GenerationConfig Helpers
  // ==========================================================================
  async function fetchWithTimeout(url, options = {}, timeoutMs = AI_FETCH_TIMEOUT_MS) {
    const controller = new AbortController();
    const timerId = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(url, {
        ...options,
        signal: controller.signal
      });
    } catch (err) {
      if (err && err.name === 'AbortError') {
        throw new Error(`[타임아웃] AI 요청이 ${Math.round(timeoutMs / 1000)}초를 초과하여 중단되었습니다. 네트워크 상태나 선택한 모델을 확인해 주세요.`);
      }
      throw new Error(`[네트워크/CORS 오류] 서버에 연결하지 못했습니다. (${err && err.message ? err.message : 'Failed to fetch'})`);
    } finally {
      clearTimeout(timerId);
    }
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function getFallbackGeminiModel(model) {
    const lower = String(model || '').trim().toLowerCase();
    if (lower.includes('3.5-flash-lite')) {
      return 'gemini-3.8-flash';
    }
    if (lower.includes('3.8-flash')) {
      return 'gemini-3.5-flash-lite';
    }
    return 'gemini-3.5-flash-lite';
  }

  function buildGeminiGenerationConfig(model, { jsonOutput = true } = {}) {
    const config = {};
    if (jsonOutput) {
      config.responseMimeType = 'application/json';
    }

    const lower = String(model || '').toLowerCase();
    // Gemini 3 계열 API 규격: temperature/topP/topK 제외, 모델별 thinkingLevel 적용
    if (lower.includes('3.8-flash')) {
      config.thinkingConfig = { thinkingLevel: 'low' };
    } else if (lower.includes('3.5-flash-lite')) {
      config.thinkingConfig = { thinkingLevel: 'minimal' };
    } else if (lower.startsWith('gemini-3')) {
      config.thinkingConfig = { thinkingLevel: 'low' };
    }

    return config;
  }

  function formatGeminiHttpError(status, responseText, model) {
    let detail = '';
    try {
      const errJson = JSON.parse(responseText);
      if (errJson && errJson.error && errJson.error.message) {
        detail = errJson.error.message;
      }
    } catch {}
    if (!detail && responseText) {
      detail = responseText.slice(0, 180);
    }

    const hints = {
      400: '요청 파라미터 또는 이미지 형식 오류',
      401: 'API 키 인증 실패',
      403: 'API 키 권한 없음 또는 잘못된 키',
      404: `모델(${model})을 찾을 수 없음`,
      429: '무료 호출 한도 초과 (잠시 후 재시도)',
      500: 'Gemini 서버 내부 오류',
      503: 'Gemini 서버 일시 과부하'
    };
    const hint = hints[status] || 'API 요청 실패';
    return `[HTTP ${status}] ${hint}${detail ? ` - ${detail}` : ''}`;
  }

  // ==========================================================================
  // 2. Storage & API Adapters (SheetsAdapter / LocalAdapter / DemoAdapter)
  // ==========================================================================

  /**
   * 모드 A: ☁️ 구글 시트 연동 어댑터 (Apps Script + Google Sheets + Drive)
   */
  const SheetsAdapter = {
    mode: 'sheets',

    async callApi(action, payload = {}, overrideConfig = null, timeoutMs = AI_FETCH_TIMEOUT_MS) {
      const cfg = overrideConfig || state.config;
      if (!cfg.scriptUrl || !cfg.pin) {
        throw new Error('Apps Script URL과 PIN이 설정되지 않았습니다.');
      }

      // Content-Type: text/plain;charset=utf-8 로 CORS Preflight(OPTIONS) 우회 + 25초 타임아웃
      const response = await fetchWithTimeout(
        cfg.scriptUrl,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'text/plain;charset=utf-8'
          },
          body: JSON.stringify({
            action,
            pin: cfg.pin,
            ...payload
          }),
          redirect: 'follow'
        },
        timeoutMs
      );

      if (!response.ok) {
        throw new Error(`[HTTP ${response.status}] Apps Script 서버 응답 오류`);
      }

      const text = await response.text();
      let data;
      try {
        data = JSON.parse(text);
      } catch {
        throw new Error('[JSON 파싱 오류] 서버 응답 형식이 올바르지 않습니다. Apps Script 배포 URL(/exec)과 액세스 권한(모든 사용자)을 확인해 주세요.');
      }

      if (!data.ok) {
        throw new Error(data.message || '서버 요청 처리 중 오류가 발생했습니다.');
      }
      return data;
    },

    getCachedCards() {
      try {
        const cached = JSON.parse(localStorage.getItem(STORAGE_KEYS.SHEETS_CACHE) || '[]');
        return Array.isArray(cached) ? cached : [];
      } catch {
        return [];
      }
    },

    saveCache(cards) {
      try {
        localStorage.setItem(STORAGE_KEYS.SHEETS_CACHE, JSON.stringify(cards));
      } catch (err) {
        console.warn('시트 캐시 저장 실패:', err);
      }
    },

    async listCards(overrideConfig = null) {
      const res = await this.callApi('list', {}, overrideConfig);
      const cards = Array.isArray(res.cards) ? res.cards : [];
      this.saveCache(cards);
      setLastSyncedNow();
      return cards;
    },

    async saveCard(cardPayload, imageDataUrl) {
      const pureBase64 = imageDataUrl
        ? (imageDataUrl.includes(',') ? imageDataUrl.split(',')[1] : imageDataUrl)
        : '';

      const res = await this.callApi('save', {
        card: cardPayload,
        imageBase64: pureBase64,
        mimeType: pureBase64 ? 'image/jpeg' : ''
      });

      setLastSyncedNow();
      return res.card || null;
    },

    async deleteCard(id) {
      await this.callApi('delete', { id });
      setLastSyncedNow();
    },

    async analyzeCardImage(dataUrl) {
      const pureBase64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
      const res = await this.callApi(
        'analyze',
        {
          imageBase64: pureBase64,
          mimeType: 'image/jpeg'
        },
        null,
        AI_FETCH_TIMEOUT_MS
      );
      return {
        data: res.data || null,
        fallbackUsed: Boolean(res.fallbackUsed),
        fallbackModel: res.fallbackModel || res.model || '',
        originalStatus: Number(res.originalStatus || 0)
      };
    },

    async testConnection(scriptUrl, pin) {
      const started = performance.now();
      try {
        const res = await this.callApi('test', {}, { scriptUrl, pin }, AI_FETCH_TIMEOUT_MS);
        const elapsedSec = ((performance.now() - started) / 1000).toFixed(1);
        return {
          model: res.model || DEFAULT_GEMINI_MODEL,
          reply: res.reply || 'OK',
          elapsedSec
        };
      } catch (err) {
        // 구버전 Code.gs에 test 액션이 없는 경우 list로 폴백해 안내
        if (err && String(err.message || '').includes('지원하지 않는 action')) {
          await this.callApi('list', {}, { scriptUrl, pin }, AI_FETCH_TIMEOUT_MS);
          const elapsedSec = ((performance.now() - started) / 1000).toFixed(1);
          return {
            model: '구버전 Code.gs',
            reply: '시트 연결 정상 (AI 핑 테스트는 최신 Code.gs 재배포 시 지원)',
            elapsedSec
          };
        }
        throw err;
      }
    },

    async getCardImageDataUrl(card) {
      if (!card.imageFileId) return null;
      const res = await this.callApi('image', { fileId: card.imageFileId });
      return res.dataUrl || null;
    },

    hasPhoto(card) {
      return Boolean(card.imageFileId || card.imageUrl);
    }
  };

  /**
   * 모드 B: 📱 폰 단독 어댑터 (IndexedDB + 브라우저 직접 Gemini REST API)
   */
  const LocalAdapter = {
    mode: 'local',

    async listCards() {
      return LocalDb.getAllCards();
    },

    async saveCard(cardPayload, imageDataUrl) {
      const now = new Date().toISOString();
      const existing = cardPayload.id ? await LocalDb.getCard(cardPayload.id) : null;
      const id = existing ? existing.id : generateId();

      const savedCard = {
        id,
        createdAt: existing ? existing.createdAt : now,
        updatedAt: now,
        name: cardPayload.name,
        company: cardPayload.company,
        department: cardPayload.department,
        title: cardPayload.title,
        mobile: cardPayload.mobile,
        phone: cardPayload.phone,
        email: cardPayload.email,
        address: cardPayload.address,
        handwritingMemo: cardPayload.handwritingMemo,
        tags: cardPayload.tags,
        metSource: cardPayload.metSource,
        memo: cardPayload.memo,
        imageFileId: '',
        imageUrl: '',
        hasLocalImage: Boolean(imageDataUrl || (existing && existing.hasLocalImage) || cardPayload.hasLocalImage)
      };

      await LocalDb.saveCardWithOptionalImage(savedCard, imageDataUrl);
      setLastSyncedNow();
      return savedCard;
    },

    async deleteCard(id) {
      await LocalDb.deleteCard(id);
      setLastSyncedNow();
    },

    async _requestGeminiOcrOnce(apiKey, model, pureBase64) {
      const prompt = [
        '당신은 한국어 및 영문 명함 OCR 전문가입니다.',
        '사진이 가로 또는 세로로 90도·180도 회전되어 있더라도 먼저 올바른 읽기 방향을 스스로 파악한 뒤 모든 텍스트를 정확하게 추출하세요.',
        '첨부된 명함 사진에서 정보를 정확하게 추출해 반드시 아래 키만 포함한 단일 JSON 객체로 응답하세요.',
        '값이 보이지 않거나 없는 항목은 빈 문자열("")로 채우고, 추측해서 지어내지 마세요.',
        '전화번호는 하이픈(-)을 포함한 읽기 좋은 형식으로 정리하세요 (예: 010-1234-5678, 02-123-4567).',
        '명함 위에 볼펜/연필 등으로 적힌 손글씨나 특이사항이 있다면 memo에 모두 적어주세요.',
        '',
        '반환할 JSON 형식:',
        '{',
        '  "name": "이름",',
        '  "company": "회사/기관명",',
        '  "department": "부서명",',
        '  "position": "직급/직책",',
        '  "mobile": "휴대폰 번호",',
        '  "phone": "회사/직통 전화번호",',
        '  "email": "이메일 주소",',
        '  "address": "회사 주소",',
        '  "memo": "명함에 적힌 손글씨 메모"',
        '}'
      ].join('\n');

      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

      const response = await fetchWithTimeout(
        endpoint,
        {
          method: 'POST',
          headers: {
            'x-goog-api-key': apiKey,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            contents: [
              {
                parts: [
                  { text: prompt },
                  {
                    inline_data: {
                      mime_type: 'image/jpeg',
                      data: pureBase64
                    }
                  }
                ]
              }
            ],
            generationConfig: buildGeminiGenerationConfig(model, { jsonOutput: true })
          })
        },
        AI_FETCH_TIMEOUT_MS
      );

      const responseText = await response.text();
      if (!response.ok) {
        const httpErr = new Error(formatGeminiHttpError(response.status, responseText, model));
        httpErr.httpStatus = response.status;
        throw httpErr;
      }

      let resultJson;
      try {
        resultJson = JSON.parse(responseText);
      } catch {
        throw new Error('[JSON 파싱 오류] Gemini API 응답 본문을 해석하지 못했습니다.');
      }

      const rawText =
        resultJson?.candidates?.[0]?.content?.parts
          ?.filter((p) => typeof p.text === 'string' && !p.thought)
          ?.map((p) => p.text)
          ?.join('') ||
        resultJson?.candidates?.[0]?.content?.parts?.[0]?.text ||
        '';

      if (!rawText) {
        const blockReason = resultJson?.promptFeedback?.blockReason || resultJson?.candidates?.[0]?.finishReason || '';
        throw new Error(`[AI 응답 비어 있음] 텍스트를 추출하지 못했습니다.${blockReason ? ` (${blockReason})` : ''}`);
      }

      const cleaned = rawText
        .replace(/^```json\s*/i, '')
        .replace(/^```\s*/i, '')
        .replace(/\s*```$/i, '')
        .trim();

      let parsed;
      try {
        parsed = JSON.parse(cleaned);
      } catch {
        throw new Error(`[JSON 파싱 오류] AI가 반환한 명함 JSON을 해석하지 못했습니다: ${cleaned.slice(0, 100)}`);
      }

      return {
        name: String(parsed.name || '').trim(),
        company: String(parsed.company || '').trim(),
        department: String(parsed.department || '').trim(),
        position: String(parsed.position || parsed.title || '').trim(),
        title: String(parsed.position || parsed.title || '').trim(),
        mobile: String(parsed.mobile || '').trim(),
        phone: String(parsed.phone || '').trim(),
        email: String(parsed.email || '').trim(),
        address: String(parsed.address || '').trim(),
        handwritingMemo: String(parsed.handwritingMemo || parsed.memo || '').trim(),
        memo: String(parsed.memo || '').trim()
      };
    },

    async analyzeCardImage(dataUrl, { onFallbackRetry } = {}) {
      const apiKey = (state.config.geminiApiKey || '').trim();
      if (!apiKey) {
        const err = new Error('Gemini API 키가 설정되지 않았습니다. 설정 탭에서 API 키를 입력하거나 직접 입력해 주세요.');
        err.code = 'NO_API_KEY';
        throw err;
      }

      const primaryModel = (state.config.geminiModel || DEFAULT_GEMINI_MODEL).trim() || DEFAULT_GEMINI_MODEL;
      const pureBase64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;

      try {
        const data = await this._requestGeminiOcrOnce(apiKey, primaryModel, pureBase64);
        return { data, fallbackUsed: false, fallbackModel: '', originalStatus: 0 };
      } catch (primaryErr) {
        const status = primaryErr && primaryErr.httpStatus;
        if (status !== 503 && status !== 429) {
          throw primaryErr;
        }

        const fallbackModel = getFallbackGeminiModel(primaryModel);
        if (typeof onFallbackRetry === 'function') {
          onFallbackRetry(status, fallbackModel);
        }

        await sleep(1000);

        try {
          const data = await this._requestGeminiOcrOnce(apiKey, fallbackModel, pureBase64);
          return {
            data,
            fallbackUsed: true,
            fallbackModel,
            originalStatus: status
          };
        } catch (fallbackErr) {
          throw new Error(
            `${primaryErr.message} / 대체 모델(${fallbackModel}) 재시도 실패: ${fallbackErr && fallbackErr.message ? fallbackErr.message : '오류 발생'}`
          );
        }
      }
    },

    async testConnection(apiKey, model) {
      const cleanKey = String(apiKey || '').trim();
      const cleanModel = String(model || DEFAULT_GEMINI_MODEL).trim() || DEFAULT_GEMINI_MODEL;
      if (!cleanKey) {
        throw new Error('테스트할 Gemini API 키를 먼저 입력해 주세요.');
      }

      const started = performance.now();
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(cleanModel)}:generateContent`;

      const response = await fetchWithTimeout(
        endpoint,
        {
          method: 'POST',
          headers: {
            'x-goog-api-key': cleanKey,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            contents: [{ parts: [{ text: 'Reply with only the word OK.' }] }],
            generationConfig: buildGeminiGenerationConfig(cleanModel, { jsonOutput: false })
          })
        },
        AI_FETCH_TIMEOUT_MS
      );

      const responseText = await response.text();
      if (!response.ok) {
        throw new Error(formatGeminiHttpError(response.status, responseText, cleanModel));
      }

      let resultJson;
      try {
        resultJson = JSON.parse(responseText);
      } catch {
        throw new Error('[JSON 파싱 오류] Gemini API 응답을 해석하지 못했습니다.');
      }

      const reply = (
        resultJson?.candidates?.[0]?.content?.parts
          ?.filter((p) => typeof p.text === 'string' && !p.thought)
          ?.map((p) => p.text)
          ?.join('') ||
        resultJson?.candidates?.[0]?.content?.parts?.[0]?.text ||
        'OK'
      ).trim().slice(0, 40);

      const elapsedSec = ((performance.now() - started) / 1000).toFixed(1);
      return { model: cleanModel, reply, elapsedSec };
    },

    async getCardImageDataUrl(card) {
      if (!card.id) return null;
      return LocalDb.getImageDataUrl(card.id);
    },

    hasPhoto(card) {
      return Boolean(card.hasLocalImage);
    }
  };

  /**
   * 모드 C: 👀 체험 모드 어댑터 (샘플 데이터 로컬 메모리/스토리지)
   */
  const DemoAdapter = {
    mode: 'demo',

    async listCards() {
      try {
        const stored = JSON.parse(localStorage.getItem(STORAGE_KEYS.DEMO_CARDS) || 'null');
        if (Array.isArray(stored) && stored.length > 0) return stored;
      } catch {}
      const initial = [...SAMPLE_CARDS];
      this._save(initial);
      return initial;
    },

    _save(cards) {
      try {
        localStorage.setItem(STORAGE_KEYS.DEMO_CARDS, JSON.stringify(cards));
      } catch {}
    },

    async saveCard(cardPayload, imageDataUrl) {
      const cards = await this.listCards();
      const now = new Date().toISOString();
      let saved;
      if (cardPayload.id) {
        const idx = cards.findIndex((c) => c.id === cardPayload.id);
        if (idx >= 0) {
          saved = {
            ...cards[idx],
            ...cardPayload,
            updatedAt: now,
            localPreviewUrl: imageDataUrl || cards[idx].localPreviewUrl || ''
          };
          cards[idx] = saved;
        }
      }
      if (!saved) {
        saved = {
          ...cardPayload,
          id: 'demo-' + Date.now(),
          createdAt: now,
          updatedAt: now,
          localPreviewUrl: imageDataUrl || ''
        };
        cards.unshift(saved);
      }
      this._save(cards);
      return saved;
    },

    async deleteCard(id) {
      const cards = (await this.listCards()).filter((c) => c.id !== id);
      this._save(cards);
    },

    async analyzeCardImage() {
      await new Promise((r) => setTimeout(r, 800));
      return {
        data: {
          name: '정우성',
          company: '(주)스마트솔루션',
          department: '전략기획실',
          position: '수석 매니저',
          title: '수석 매니저',
          mobile: '010-3456-7890',
          phone: '02-555-0192',
          email: 'ws.jung@smartsolution.kr',
          address: '서울특별시 강남구 봉은사로 420, 7층',
          handwritingMemo: 'AI 체험 인식 테스트 - 다음 달 미팅 예정',
          memo: 'AI 체험 인식 테스트 - 다음 달 미팅 예정'
        },
        fallbackUsed: false,
        fallbackModel: '',
        originalStatus: 0
      };
    },

    async getCardImageDataUrl(card) {
      return card.localPreviewUrl || null;
    },

    hasPhoto(card) {
      return Boolean(card.localPreviewUrl);
    }
  };

  function getActiveAdapter() {
    switch (state.config.mode) {
      case 'sheets':
        return SheetsAdapter;
      case 'local':
        return LocalAdapter;
      case 'demo':
        return DemoAdapter;
      default:
        return null;
    }
  }

  // ==========================================================================
  // 3. App State & Initialization
  // ==========================================================================
  const state = {
    config: {
      mode: '', // '' | 'local' | 'sheets' | 'demo'
      scriptUrl: '',
      pin: '',
      geminiApiKey: '',
      geminiModel: DEFAULT_GEMINI_MODEL
    },
    settingsTabMode: 'local', // 설정 탭에서 현재 보고 있는 설정 패널
    setupTabMode: 'local',    // 초기 모달에서 현재 보고 있는 탭
    presets: {
      tags: [...DEFAULT_PRESETS.tags],
      metSources: [...DEFAULT_PRESETS.metSources]
    },
    editingPresetType: 'tags',
    cards: [],
    activeTab: 'list',
    searchQuery: '',
    selectedTag: 'ALL',
    sortBy: 'newest',
    pendingImageBase64: '',
    pendingImageMeta: null,
    editingCardId: '',
    isLoading: false,
    deferredInstallPrompt: null,
    confirmCallback: null
  };

  const $ = (id) => document.getElementById(id);

  document.addEventListener('DOMContentLoaded', async () => {
    initTheme();
    loadConfigFromStorage();
    loadPresetsFromStorage();
    bindEvents();
    registerServiceWorker();
    syncSettingsFormsFromConfig();
    renderPresetsUI();
    updateModeUI();

    if (!state.config.mode) {
      renderAll();
      openSetupModal('local');
    } else {
      await loadCardsForActiveMode({ silent: true });
    }
  });

  function registerServiceWorker() {
    if ('serviceWorker' in navigator) {
      window.addEventListener('load', () => {
        navigator.serviceWorker
          .register('./sw.js')
          .then((reg) => {
            reg.update().catch(() => {});
          })
          .catch((err) => {
            console.warn('Service Worker 등록 실패:', err);
          });
      });
    }
  }

  function loadConfigFromStorage() {
    let loaded = null;
    try {
      loaded = JSON.parse(localStorage.getItem(STORAGE_KEYS.CONFIG) || 'null');
    } catch {
      loaded = null;
    }

    // 기존 v1 설정이 있으면 자동으로 시트 연동 모드로 마이그레이션
    if (!loaded) {
      try {
        const legacy = JSON.parse(localStorage.getItem(STORAGE_KEYS.LEGACY_CONFIG) || 'null');
        const legacyDemo = localStorage.getItem('myCardApp_demo_mode_v1') === 'true';
        if (legacy && legacy.scriptUrl && legacy.pin) {
          loaded = {
            mode: 'sheets',
            scriptUrl: legacy.scriptUrl,
            pin: legacy.pin,
            geminiApiKey: '',
            geminiModel: DEFAULT_GEMINI_MODEL
          };
          localStorage.setItem(STORAGE_KEYS.CONFIG, JSON.stringify(loaded));
        } else if (legacyDemo) {
          loaded = {
            mode: 'demo',
            scriptUrl: '',
            pin: '',
            geminiApiKey: '',
            geminiModel: DEFAULT_GEMINI_MODEL
          };
        }
      } catch {}
    }

    if (loaded && typeof loaded === 'object') {
      let model = String(loaded.geminiModel || DEFAULT_GEMINI_MODEL).trim() || DEFAULT_GEMINI_MODEL;
      const version = Number(loaded.configVersion || 0);
      // v3 업그레이드: 이전 기본값(gemini-3.8-flash)을 초고속 기본 모델(gemini-3.5-flash-lite)로 자동 전환
      let migrated = false;
      if (version < CONFIG_SCHEMA_VERSION) {
        if (model === 'gemini-3.8-flash') {
          model = DEFAULT_GEMINI_MODEL;
        }
        migrated = true;
      }

      state.config = {
        configVersion: CONFIG_SCHEMA_VERSION,
        mode: loaded.mode || '',
        scriptUrl: String(loaded.scriptUrl || '').trim(),
        pin: String(loaded.pin || '').trim(),
        geminiApiKey: String(loaded.geminiApiKey || '').trim(),
        geminiModel: model
      };

      if (migrated) {
        localStorage.setItem(STORAGE_KEYS.CONFIG, JSON.stringify(state.config));
      }
    }

    state.settingsTabMode = state.config.mode === 'sheets' ? 'sheets' : 'local';
  }

  function persistConfig() {
    state.config.configVersion = CONFIG_SCHEMA_VERSION;
    localStorage.setItem(STORAGE_KEYS.CONFIG, JSON.stringify(state.config));
    syncSettingsFormsFromConfig();
    updateModeUI();
  }

  // ==========================================================================
  // 3.5. User-Editable Presets (태그 / 만난 경로 추천 버튼)
  // ==========================================================================
  function normalizePresetList(list, fallback) {
    if (!Array.isArray(list)) return [...fallback];
    const clean = [];
    list.forEach((item) => {
      const val = String(item || '').trim();
      if (val && !clean.includes(val)) clean.push(val);
    });
    return clean;
  }

  function loadPresetsFromStorage() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEYS.PRESETS) || 'null');
      if (saved && typeof saved === 'object') {
        state.presets = {
          tags: normalizePresetList(saved.tags, DEFAULT_PRESETS.tags),
          metSources: normalizePresetList(saved.metSources, DEFAULT_PRESETS.metSources)
        };
        return;
      }
    } catch {}
    state.presets = {
      tags: [...DEFAULT_PRESETS.tags],
      metSources: [...DEFAULT_PRESETS.metSources]
    };
  }

  function savePresetsToStorage() {
    localStorage.setItem(STORAGE_KEYS.PRESETS, JSON.stringify(state.presets));
    renderPresetsUI();
  }

  function renderPresetsUI() {
    // 1. 명함 등록 화면 - 태그 추천 칩 + ⚙️ 편집
    const tagContainer = $('quickTagChips');
    if (tagContainer) {
      tagContainer.innerHTML = '';
      state.presets.tags.forEach((tag) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'quick-chip';
        btn.textContent = `+ ${tag}`;
        btn.addEventListener('click', () => appendTagToInput(tag));
        tagContainer.appendChild(btn);
      });
      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'quick-chip quick-chip-edit';
      editBtn.textContent = '⚙️ 편집';
      editBtn.addEventListener('click', () => openPresetModal('tags'));
      tagContainer.appendChild(editBtn);
    }

    // 2. 명함 등록 화면 - 만난 경로 추천 칩 + ⚙️ 편집
    const metContainer = $('quickMetChips');
    if (metContainer) {
      metContainer.innerHTML = '';
      state.presets.metSources.forEach((met) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'quick-chip';
        btn.textContent = met;
        btn.addEventListener('click', () => {
          $('fieldMetSource').value = met;
        });
        metContainer.appendChild(btn);
      });
      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'quick-chip quick-chip-edit';
      editBtn.textContent = '⚙️ 편집';
      editBtn.addEventListener('click', () => openPresetModal('metSources'));
      metContainer.appendChild(editBtn);
    }

    // 3. 설정 탭 미리보기
    renderSettingsPresetPreview('settingsTagPresetPreview', state.presets.tags, '#');
    renderSettingsPresetPreview('settingsMetPresetPreview', state.presets.metSources, '');
  }

  function renderSettingsPresetPreview(containerId, items, prefix) {
    const el = $(containerId);
    if (!el) return;
    el.innerHTML = '';
    if (!items || items.length === 0) {
      const empty = document.createElement('span');
      empty.className = 'preset-preview-empty';
      empty.textContent = '등록된 항목이 없습니다. 편집을 눌러 추가하세요.';
      el.appendChild(empty);
      return;
    }
    items.forEach((item) => {
      const pill = document.createElement('span');
      pill.className = prefix ? 'pill' : 'pill pill-met';
      pill.textContent = `${prefix}${item}`;
      el.appendChild(pill);
    });
  }

  function openPresetModal(type) {
    state.editingPresetType = type === 'metSources' ? 'metSources' : 'tags';
    const isTags = state.editingPresetType === 'tags';
    $('presetModalTitle').textContent = isTags ? '자주 쓰는 태그 편집' : '자주 쓰는 만난 경로 편집';
    $('presetNewInput').placeholder = isTags ? '새 태그 이름 입력 (예: 잠재고객)' : '새 만난 경로 입력 (예: 링크드인)';
    $('presetNewInput').value = '';
    renderPresetEditList();
    $('presetModal').classList.remove('hidden');
  }

  function renderPresetEditList() {
    const listEl = $('presetEditList');
    const type = state.editingPresetType;
    const items = state.presets[type] || [];
    listEl.innerHTML = '';

    if (items.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'preset-preview-empty';
      empty.style.textAlign = 'center';
      empty.style.padding = '16px 0';
      empty.textContent = '등록된 추천 항목이 없습니다. 위에서 새 항목을 추가하거나 기본값을 복원해 보세요.';
      listEl.appendChild(empty);
      return;
    }

    items.forEach((item, index) => {
      const row = document.createElement('div');
      row.className = 'preset-edit-item';

      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'preset-edit-input';
      input.value = item;
      input.maxLength = 30;
      input.setAttribute('aria-label', `${item} 이름 수정`);
      input.addEventListener('change', () => {
        const nextVal = input.value.trim();
        if (!nextVal) {
          input.value = item;
          showToast('빈 이름은 저장할 수 없습니다. 삭제하려면 × 버튼을 눌러 주세요.');
          return;
        }
        const currentList = state.presets[type];
        if (currentList.some((v, i) => i !== index && v === nextVal)) {
          input.value = item;
          showToast('이미 동일한 항목이 있습니다.');
          return;
        }
        currentList[index] = nextVal;
        savePresetsToStorage();
        renderPresetEditList();
        showToast('항목 이름이 수정되었습니다.');
      });

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'preset-del-btn';
      delBtn.innerHTML = '&times;';
      delBtn.setAttribute('aria-label', `${item} 삭제`);
      delBtn.addEventListener('click', () => {
        state.presets[type].splice(index, 1);
        savePresetsToStorage();
        renderPresetEditList();
      });

      row.appendChild(input);
      row.appendChild(delBtn);
      listEl.appendChild(row);
    });
  }

  function handlePresetAddSubmit(e) {
    e.preventDefault();
    const input = $('presetNewInput');
    const val = input.value.trim();
    if (!val) {
      showToast('추가할 항목 이름을 입력해 주세요.');
      input.focus();
      return;
    }

    const type = state.editingPresetType;
    if (state.presets[type].includes(val)) {
      showToast('이미 등록된 항목입니다.');
      input.focus();
      return;
    }

    state.presets[type].push(val);
    savePresetsToStorage();
    renderPresetEditList();
    input.value = '';
    input.focus();
  }

  function restoreDefaultPresetsForType(type) {
    state.presets[type] = [...DEFAULT_PRESETS[type]];
    savePresetsToStorage();
    renderPresetEditList();
    showToast(type === 'tags' ? '태그 프리셋을 기본값으로 복원했습니다.' : '만난 경로 프리셋을 기본값으로 복원했습니다.');
  }

  function syncSettingsFormsFromConfig() {
    $('settingGeminiKey').value = state.config.geminiApiKey || '';
    $('settingScriptUrl').value = state.config.scriptUrl || '';
    $('settingPin').value = state.config.pin || '';

    const model = state.config.geminiModel || DEFAULT_GEMINI_MODEL;
    if (PRESET_GEMINI_MODELS.includes(model)) {
      $('settingGeminiModel').value = model;
      $('customModelWrap').classList.add('hidden');
      $('settingCustomModel').value = '';
    } else {
      $('settingGeminiModel').value = 'custom';
      $('customModelWrap').classList.remove('hidden');
      $('settingCustomModel').value = model;
    }

    setSettingsModeTab(state.settingsTabMode);
  }

  function setLastSyncedNow() {
    localStorage.setItem(STORAGE_KEYS.LAST_SYNCED, new Date().toISOString());
    updateStatsUI();
  }

  // ==========================================================================
  // 4. Theme Management
  // ==========================================================================
  function initTheme() {
    const saved = localStorage.getItem(STORAGE_KEYS.THEME) || 'light';
    applyTheme(saved);
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
      if ((localStorage.getItem(STORAGE_KEYS.THEME) || 'light') === 'system') {
        applyTheme('system');
      }
    });
  }

  function applyTheme(mode) {
    localStorage.setItem(STORAGE_KEYS.THEME, mode);
    const isDark =
      mode === 'dark' ||
      (mode === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);

    document.documentElement.setAttribute('data-theme', isDark ? 'dark' : 'light');
    const metaTheme = $('metaThemeColor');
    if (metaTheme) {
      metaTheme.setAttribute('content', isDark ? '#0B1120' : '#2563EB');
    }

    document.querySelectorAll('.theme-opt').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.theme === mode);
    });
  }

  // ==========================================================================
  // 5. Event Bindings
  // ==========================================================================
  function bindEvents() {
    // Bottom navigation tabs
    document.querySelectorAll('.nav-item').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    // Header badge & actions
    $('connectionBadge').addEventListener('click', () => {
      if (!state.config.mode) {
        openSetupModal('local');
      } else {
        switchTab('settings');
      }
    });

    $('btnQuickSync').addEventListener('click', () => {
      if (!state.config.mode) {
        openSetupModal('local');
        return;
      }
      loadCardsForActiveMode({ silent: false });
    });

    $('btnThemeToggle').addEventListener('click', () => {
      const currentDark = document.documentElement.getAttribute('data-theme') === 'dark';
      applyTheme(currentDark ? 'light' : 'dark');
    });

    $('btnBannerConnect').addEventListener('click', () => openSetupModal('local'));

    // Search & Sort
    $('searchInput').addEventListener('input', (e) => {
      state.searchQuery = e.target.value;
      $('btnClearSearch').classList.toggle('hidden', !state.searchQuery);
      renderCardList();
    });

    $('btnClearSearch').addEventListener('click', () => {
      state.searchQuery = '';
      $('searchInput').value = '';
      $('btnClearSearch').classList.add('hidden');
      renderCardList();
      $('searchInput').focus();
    });

    $('sortSelect').addEventListener('change', (e) => {
      state.sortBy = e.target.value;
      renderCardList();
    });

    $('btnEmptyAdd').addEventListener('click', () => switchTab('register'));

    // Camera & Gallery Capture (Separate inputs for iOS & Android)
    $('btnCamera').addEventListener('click', () => $('cameraInput').click());
    $('btnGallery').addEventListener('click', () => $('galleryInput').click());
    $('cameraInput').addEventListener('change', handlePhotoSelected);
    $('galleryInput').addEventListener('change', handlePhotoSelected);

    $('btnAnalyzeAI').addEventListener('click', () => {
      if (state.pendingImageBase64) {
        analyzeBusinessCardImage(state.pendingImageBase64, { explicitTrigger: true });
      }
    });

    $('btnRemovePhoto').addEventListener('click', clearSelectedPhoto);

    // Register / Edit Form
    $('cardForm').addEventListener('submit', handleCardFormSubmit);
    $('btnResetForm').addEventListener('click', () => {
      resetCardForm();
      showToast('입력 폼이 초기화되었습니다.');
    });
    $('btnCancelEdit').addEventListener('click', () => {
      resetCardForm();
      switchTab('list');
    });

    // Preset Management (Settings tab & Preset modal)
    $('btnSettingsEditTags').addEventListener('click', () => openPresetModal('tags'));
    $('btnSettingsEditMets').addEventListener('click', () => openPresetModal('metSources'));
    $('btnResetAllPresets').addEventListener('click', () => {
      openConfirmModal(
        '태그 및 만난 경로 프리셋을 초기화할까요?',
        '직접 추가하거나 수정한 추천 버튼들이 모두 기본값으로 복원됩니다.',
        () => {
          state.presets = {
            tags: [...DEFAULT_PRESETS.tags],
            metSources: [...DEFAULT_PRESETS.metSources]
          };
          savePresetsToStorage();
          showToast('태그 및 만난 경로 프리셋이 기본값으로 초기화되었습니다.');
        }
      );
    });
    $('presetAddForm').addEventListener('submit', handlePresetAddSubmit);
    $('btnPresetRestoreDefault').addEventListener('click', () => {
      restoreDefaultPresetsForType(state.editingPresetType);
    });

    // Setup Modal Tabs & Forms
    document.querySelectorAll('[data-setup-tab]').forEach((tab) => {
      tab.addEventListener('click', () => setSetupModalTab(tab.dataset.setupTab));
    });
    bindPasswordToggle('btnToggleSetupGeminiKey', 'setupGeminiKey');
    $('setupLocalForm').addEventListener('submit', handleSetupLocalSubmit);
    $('setupSheetsForm').addEventListener('submit', handleSetupSheetsSubmit);
    $('btnStartDemo').addEventListener('click', async () => {
      closeModal('setupModal');
      await activateDemoMode();
      showToast('샘플 명함 3건으로 체험 모드를 시작합니다.');
    });

    // Settings Mode Tabs & Forms
    document.querySelectorAll('[data-settings-mode]').forEach((tab) => {
      tab.addEventListener('click', () => setSettingsModeTab(tab.dataset.settingsMode));
    });

    bindPasswordToggle('btnToggleGeminiKey', 'settingGeminiKey');
    bindPasswordToggle('btnTogglePin', 'settingPin');

    $('settingGeminiModel').addEventListener('change', (e) => {
      $('customModelWrap').classList.toggle('hidden', e.target.value !== 'custom');
    });

    $('localSettingsForm').addEventListener('submit', handleLocalSettingsSave);
    $('btnTestLocalApi').addEventListener('click', handleTestLocalApi);
    $('btnClearGeminiKey').addEventListener('click', () => {
      openConfirmModal(
        'Gemini API 키를 삭제할까요?',
        '이 기기에 저장된 API 키를 삭제합니다. 저장된 명함은 유지되며 수동 입력은 계속 사용할 수 있습니다.',
        () => {
          state.config.geminiApiKey = '';
          persistConfig();
          showToast('Gemini API 키가 삭제되었습니다.');
        }
      );
    });

    $('sheetsSettingsForm').addEventListener('submit', handleSheetsSettingsSave);
    $('btnTestSheetsApi').addEventListener('click', handleTestSheetsApi);
    $('btnClearSheetsConfig').addEventListener('click', () => {
      openConfirmModal(
        '구글 시트 연결을 해제할까요?',
        '이 기기에 저장된 Apps Script URL과 PIN을 삭제합니다. Google Sheets 데이터는 삭제되지 않습니다.',
        async () => {
          state.config.scriptUrl = '';
          state.config.pin = '';
          if (state.config.mode === 'sheets') {
            state.config.mode = 'local';
            state.settingsTabMode = 'local';
          }
          persistConfig();
          await loadCardsForActiveMode({ silent: true });
          showToast('구글 시트 연결이 해제되어 폰 단독 모드로 전환되었습니다.');
        }
      );
    });

    // Data Management & Backup / Restore
    $('btnSyncNow').addEventListener('click', () => {
      if (!state.config.mode) {
        openSetupModal('local');
        return;
      }
      loadCardsForActiveMode({ silent: false });
    });

    $('btnExportCsv').addEventListener('click', exportCardsToCsv);
    $('btnExportJsonBackup').addEventListener('click', exportLocalJsonBackup);
    $('btnImportJsonBackup').addEventListener('click', () => $('jsonRestoreInput').click());
    $('jsonRestoreInput').addEventListener('change', handleJsonRestoreSelected);

    $('btnToggleDemoMode').addEventListener('click', async () => {
      if (state.config.mode === 'demo') {
        const nextMode = (state.config.scriptUrl && state.config.pin) ? 'sheets' : 'local';
        state.config.mode = nextMode;
        state.settingsTabMode = nextMode;
        persistConfig();
        await loadCardsForActiveMode({ silent: true });
        showToast(nextMode === 'sheets' ? '구글 시트 연동 모드로 복귀했습니다.' : '폰 단독 모드로 전환했습니다.');
      } else {
        await activateDemoMode();
        showToast('체험 모드(샘플 데이터)가 활성화되었습니다.');
        switchTab('list');
      }
    });

    // Theme selector buttons
    document.querySelectorAll('.theme-opt').forEach((btn) => {
      btn.addEventListener('click', () => applyTheme(btn.dataset.theme));
    });

    // Modal close buttons & backdrop click
    document.querySelectorAll('[data-close-modal]').forEach((btn) => {
      btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
    });

    document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
      backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop && backdrop.id !== 'setupModal') {
          closeModal(backdrop.id);
        }
      });
    });

    // Confirm modal actions
    $('btnConfirmCancel').addEventListener('click', () => closeModal('confirmModal'));
    $('btnConfirmOk').addEventListener('click', () => {
      const cb = state.confirmCallback;
      closeModal('confirmModal');
      if (typeof cb === 'function') cb();
    });

    // PWA Install Prompt
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      state.deferredInstallPrompt = e;
      $('btnInstallPwa').classList.remove('hidden');
    });

    $('btnInstallPwa').addEventListener('click', async () => {
      if (!state.deferredInstallPrompt) return;
      state.deferredInstallPrompt.prompt();
      const result = await state.deferredInstallPrompt.userChoice;
      if (result.outcome === 'accepted') {
        showToast('앱 설치가 시작되었습니다.');
      }
      state.deferredInstallPrompt = null;
      $('btnInstallPwa').classList.add('hidden');
    });
  }

  function bindPasswordToggle(btnId, inputId) {
    $(btnId).addEventListener('click', () => {
      const input = $(inputId);
      const showing = input.type === 'text';
      input.type = showing ? 'password' : 'text';
      $(btnId).textContent = showing ? '보기' : '숨김';
    });
  }

  // ==========================================================================
  // 6. Mode & Navigation UI Management
  // ==========================================================================
  function switchTab(tabName) {
    state.activeTab = tabName;
    document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
    const targetView = $(`view-${tabName}`);
    if (targetView) targetView.classList.add('active');

    document.querySelectorAll('.nav-item').forEach((item) => {
      item.classList.toggle('active', item.dataset.tab === tabName);
    });

    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  function setSetupModalTab(mode) {
    state.setupTabMode = mode === 'sheets' ? 'sheets' : 'local';
    document.querySelectorAll('[data-setup-tab]').forEach((tab) => {
      const active = tab.dataset.setupTab === state.setupTabMode;
      tab.classList.toggle('active', active);
      tab.setAttribute('aria-selected', String(active));
    });
    $('setupLocalForm').classList.toggle('active', state.setupTabMode === 'local');
    $('setupSheetsForm').classList.toggle('active', state.setupTabMode === 'sheets');
  }

  function setSettingsModeTab(mode) {
    state.settingsTabMode = mode === 'sheets' ? 'sheets' : 'local';
    document.querySelectorAll('[data-settings-mode]').forEach((tab) => {
      const active = tab.dataset.settingsMode === state.settingsTabMode;
      tab.classList.toggle('active', active);
      tab.setAttribute('aria-selected', String(active));
    });
    $('localSettingsForm').classList.toggle('active', state.settingsTabMode === 'local');
    $('sheetsSettingsForm').classList.toggle('active', state.settingsTabMode === 'sheets');
  }

  function updateModeUI() {
    const badge = $('connectionBadge');
    const banner = $('demoBanner');
    const mode = state.config.mode;

    if (mode === 'local') {
      badge.textContent = '📱 폰 저장';
      badge.dataset.state = 'local';
      banner.classList.add('hidden');
      $('aiModelPill').textContent = state.config.geminiApiKey
        ? state.config.geminiModel || DEFAULT_GEMINI_MODEL
        : '수동 입력 모드';
      $('photoPanelDesc').textContent = state.config.geminiApiKey
        ? '사진을 선택하면 1280px로 최적화 후 Gemini AI가 자동 추출하고 폰(IndexedDB)에 안전하게 저장합니다.'
        : '사진은 폰(IndexedDB)에 저장됩니다. AI 자동 인식을 쓰려면 설정 탭에서 Gemini API 키를 입력해 주세요.';
      $('syncActionDesc').textContent = '이 기기의 IndexedDB에서 명함 목록을 다시 불러옵니다.';
    } else if (mode === 'sheets') {
      badge.textContent = '☁️ 시트 연동';
      badge.dataset.state = 'sheets';
      banner.classList.add('hidden');
      $('aiModelPill').textContent = 'Apps Script AI';
      $('photoPanelDesc').textContent =
        '사진을 선택하면 1280px로 최적화 후 Apps Script(Gemini AI)가 정보를 추출하고 Google Drive에 보관합니다.';
      $('syncActionDesc').textContent = 'Google Sheets에서 최신 명함 목록을 불러옵니다.';
    } else if (mode === 'demo') {
      badge.textContent = '👀 체험 중';
      badge.dataset.state = 'demo';
      banner.classList.remove('hidden');
      $('aiModelPill').textContent = '체험용 AI';
      $('photoPanelDesc').textContent =
        '체험 모드입니다. 사진을 선택하면 샘플 AI 인식 결과를 미리 확인할 수 있습니다.';
      $('syncActionDesc').textContent = '체험용 샘플 명함 목록을 다시 불러옵니다.';
    } else {
      badge.textContent = '미설정';
      badge.dataset.state = 'disconnected';
      banner.classList.add('hidden');
      $('aiModelPill').textContent = 'Gemini AI';
    }

    // 폰 단독 모드 백업/복원 버튼 강조 표시 (시트 연동 모드에서도 IndexedDB 백업이 필요하면 접근 가능하되 폰 모드 중심으로 안내)
    const showLocalBackup = mode !== 'sheets';
    document.querySelectorAll('.local-backup-item').forEach((el) => {
      el.classList.toggle('hidden', !showLocalBackup);
    });

    $('demoToggleTitle').textContent =
      mode === 'demo' ? '체험 모드(샘플 데이터) 끄기' : '체험 모드(샘플 데이터) 켜기';
    $('demoToggleDesc').textContent =
      mode === 'demo'
        ? '현재 샘플 데이터로 동작 중입니다. 탭하여 원래 모드로 돌아갑니다.'
        : '샘플 명함 3건으로 앱 기능을 미리 테스트합니다.';

    updateStatsUI();
  }

  function updateStatsUI() {
    const modeLabel =
      state.config.mode === 'local'
        ? '📱 폰 저장'
        : state.config.mode === 'sheets'
          ? '☁️ 시트'
          : state.config.mode === 'demo'
            ? '👀 체험'
            : '미설정';
    $('statTotalCards').textContent = `${modeLabel} · ${state.cards.length}건`;

    const last = localStorage.getItem(STORAGE_KEYS.LAST_SYNCED);
    if (last && (state.config.mode === 'sheets' || state.config.mode === 'local')) {
      const d = new Date(last);
      $('statLastSynced').textContent = isNaN(d.getTime())
        ? '-'
        : `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    } else if (state.config.mode === 'demo') {
      $('statLastSynced').textContent = '샘플 데이터';
    } else {
      $('statLastSynced').textContent = '-';
    }
  }

  function setLoading(loading) {
    state.isLoading = loading;
    $('topProgress').classList.toggle('hidden', !loading);
    $('btnQuickSync').classList.toggle('spinning', loading);
  }

  // ==========================================================================
  // 7. Data Loading & Mode Activation Handlers
  // ==========================================================================
  async function loadCardsForActiveMode({ silent = false } = {}) {
    const adapter = getActiveAdapter();
    if (!adapter) {
      state.cards = [];
      renderAll();
      return;
    }

    // 구글 시트 모드일 때는 캐시를 먼저 즉시 렌더링해 체감 속도 향상
    if (adapter.mode === 'sheets') {
      const cached = SheetsAdapter.getCachedCards();
      if (cached.length > 0 && state.cards.length === 0) {
        state.cards = cached;
        renderAll();
      }
    }

    setLoading(true);
    try {
      const cards = await adapter.listCards();
      state.cards = cards;
      renderAll();
      if (!silent) {
        const prefix = adapter.mode === 'sheets' ? 'Google Sheets에서' : '저장소에서';
        showToast(`${prefix} 명함 ${cards.length}건을 불러왔습니다.`);
      }
    } catch (err) {
      console.error(err);
      showToast(err.message || '명함 목록을 불러오지 못했습니다.');
    } finally {
      setLoading(false);
    }
  }

  async function activateDemoMode() {
    state.config.mode = 'demo';
    persistConfig();
    await loadCardsForActiveMode({ silent: true });
  }

  function openSetupModal(defaultTab = 'local') {
    $('setupGeminiKey').value = state.config.geminiApiKey || '';
    $('setupScriptUrl').value = state.config.scriptUrl || '';
    $('setupPin').value = state.config.pin || '';
    setSetupModalTab(defaultTab);
    $('setupModal').classList.remove('hidden');
  }

  function validateSheetsInputs(url, pin) {
    if (!url || !/^https:\/\/script\.google\.com\/macros\/s\/.+\/exec/.test(url.trim())) {
      return '올바른 Google Apps Script 웹앱 URL(.../exec)을 입력해 주세요.';
    }
    if (!/^\d{4,6}$/.test(String(pin).trim())) {
      return '접속 비밀번호(PIN)는 4~6자리 숫자로 입력해 주세요.';
    }
    return '';
  }

  async function handleSetupLocalSubmit(e) {
    e.preventDefault();
    const apiKey = $('setupGeminiKey').value.trim();

    state.config.mode = 'local';
    state.config.geminiApiKey = apiKey;
    state.config.geminiModel = state.config.geminiModel || DEFAULT_GEMINI_MODEL;
    state.settingsTabMode = 'local';
    persistConfig();

    closeModal('setupModal');
    await loadCardsForActiveMode({ silent: true });
    showToast(
      apiKey
        ? '📱 폰 단독 모드로 시작합니다! (AI 명함 인식 준비 완료)'
        : '📱 폰 단독 모드(수동 입력)로 시작합니다! API 키는 설정에서 언제든 추가할 수 있습니다.'
    );
  }

  async function handleSetupSheetsSubmit(e) {
    e.preventDefault();
    const url = $('setupScriptUrl').value.trim();
    const pin = $('setupPin').value.trim();
    const errorMsg = validateSheetsInputs(url, pin);
    if (errorMsg) {
      showToast(errorMsg);
      return;
    }

    const btn = $('btnSetupSheetsSubmit');
    btn.disabled = true;
    btn.textContent = '연결 확인 중...';
    setLoading(true);

    try {
      const cards = await SheetsAdapter.listCards({ scriptUrl: url, pin });
      state.config.mode = 'sheets';
      state.config.scriptUrl = url;
      state.config.pin = pin;
      state.settingsTabMode = 'sheets';
      persistConfig();

      state.cards = cards;
      renderAll();
      closeModal('setupModal');
      showToast(`☁️ 구글 시트 연결 성공! 명함 ${cards.length}건을 불러왔습니다.`);
    } catch (err) {
      showToast(err.message || '연결에 실패했습니다. URL과 PIN을 확인해 주세요.');
    } finally {
      btn.disabled = false;
      btn.textContent = '연결하고 시작하기';
      setLoading(false);
    }
  }

  async function handleLocalSettingsSave(e) {
    e.preventDefault();
    const apiKey = $('settingGeminiKey').value.trim();
    const selectedModel = $('settingGeminiModel').value;
    const customModel = $('settingCustomModel').value.trim();

    if (selectedModel === 'custom' && !customModel) {
      showToast('직접 입력할 Gemini 모델명을 입력해 주세요.');
      $('settingCustomModel').focus();
      return;
    }

    state.config.mode = 'local';
    state.config.geminiApiKey = apiKey;
    state.config.geminiModel = selectedModel === 'custom' ? customModel : selectedModel;
    state.settingsTabMode = 'local';
    persistConfig();

    await loadCardsForActiveMode({ silent: true });
    showToast(
      apiKey
        ? `📱 폰 단독 모드가 적용되었습니다. (모델: ${state.config.geminiModel})`
        : '📱 폰 단독 모드(수동 입력)가 적용되었습니다.'
    );
  }

  async function handleSheetsSettingsSave(e) {
    e.preventDefault();
    const url = $('settingScriptUrl').value.trim();
    const pin = $('settingPin').value.trim();
    const errorMsg = validateSheetsInputs(url, pin);
    if (errorMsg) {
      showToast(errorMsg);
      return;
    }

    const btn = $('btnSaveSheetsSettings');
    btn.disabled = true;
    btn.textContent = '연결 확인 중...';
    setLoading(true);

    try {
      const cards = await SheetsAdapter.listCards({ scriptUrl: url, pin });
      state.config.mode = 'sheets';
      state.config.scriptUrl = url;
      state.config.pin = pin;
      state.settingsTabMode = 'sheets';
      persistConfig();

      state.cards = cards;
      renderAll();
      showToast(`☁️ 구글 시트 연동 모드가 적용되었습니다. (${cards.length}건)`);
    } catch (err) {
      showToast(err.message || '연결 확인에 실패했습니다.');
    } finally {
      btn.disabled = false;
      btn.textContent = '시트 연결 및 적용';
      setLoading(false);
    }
  }

  // ==========================================================================
  // 8. Image Optimization (Canvas 1280px, JPEG 0.8) & AI Recognition
  // ==========================================================================
  async function handlePhotoSelected(e) {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;

    try {
      const resized = await resizeImageToBase64(file, IMAGE_MAX_WIDTH, IMAGE_JPEG_QUALITY);
      state.pendingImageBase64 = resized.dataUrl;
      state.pendingImageMeta = resized;

      $('photoPreviewImg').src = resized.dataUrl;
      $('photoMetaBadge').textContent = `${resized.width}×${resized.height}px · ${resized.sizeKB}KB 최적화`;
      $('photoPreviewWrap').classList.remove('hidden');

      await analyzeBusinessCardImage(resized.dataUrl, { explicitTrigger: false });
    } catch (err) {
      console.error(err);
      showToast('이미지를 처리하지 못했습니다. 다른 사진으로 시도해 주세요.');
    }
  }

  function resizeImageToBase64(file, maxWidth = 1280, quality = 0.8) {
    return new Promise((resolve, reject) => {
      const objectUrl = URL.createObjectURL(file);
      const img = new Image();

      img.onload = () => {
        try {
          let targetW = img.naturalWidth || img.width;
          let targetH = img.naturalHeight || img.height;

          if (targetW > maxWidth) {
            const ratio = maxWidth / targetW;
            targetW = maxWidth;
            targetH = Math.round(targetH * ratio);
          }

          const canvas = document.createElement('canvas');
          canvas.width = targetW;
          canvas.height = targetH;

          const ctx = canvas.getContext('2d');
          ctx.fillStyle = '#FFFFFF';
          ctx.fillRect(0, 0, targetW, targetH);
          ctx.drawImage(img, 0, 0, targetW, targetH);

          const dataUrl = canvas.toDataURL('image/jpeg', quality);
          const base64Bytes = Math.round(((dataUrl.length - 'data:image/jpeg;base64,'.length) * 3) / 4);
          const sizeKB = Math.max(1, Math.round(base64Bytes / 1024));

          URL.revokeObjectURL(objectUrl);
          resolve({ dataUrl, width: targetW, height: targetH, sizeKB });
        } catch (err) {
          URL.revokeObjectURL(objectUrl);
          reject(err);
        }
      };

      img.onerror = () => {
        URL.revokeObjectURL(objectUrl);
        reject(new Error('이미지 로드 실패'));
      };

      img.src = objectUrl;
    });
  }

  async function handleTestLocalApi() {
    const apiKey = $('settingGeminiKey').value.trim();
    const selectedModel = $('settingGeminiModel').value;
    const customModel = $('settingCustomModel').value.trim();
    const model = selectedModel === 'custom' ? customModel : selectedModel;

    if (!apiKey) {
      showInlineResult('localApiTestResult', 'Gemini API 키를 먼저 입력해 주세요.', false);
      showToast('Gemini API 키를 먼저 입력해 주세요.', { isError: true });
      $('settingGeminiKey').focus();
      return;
    }
    if (!model) {
      showInlineResult('localApiTestResult', '테스트할 모델명을 입력해 주세요.', false);
      $('settingCustomModel').focus();
      return;
    }

    const btn = $('btnTestLocalApi');
    btn.disabled = true;
    btn.textContent = '⚡ 연결 테스트 중...';
    showInlineResult('localApiTestResult', `${model} 모델에 테스트 요청을 보내는 중...`, null);
    setLoading(true);

    try {
      const res = await LocalAdapter.testConnection(apiKey, model);
      const msg = `✅ 연결 성공! (${res.elapsedSec}초 · ${res.model}) — 응답: "${res.reply}"`;
      showInlineResult('localApiTestResult', msg, true);
      showToast(`API 연결 성공 (${res.elapsedSec}초)`);
    } catch (err) {
      console.error(err);
      const errMsg = err && err.message ? err.message : '알 수 없는 오류가 발생했습니다.';
      showInlineResult('localApiTestResult', `❌ 연결 실패: ${errMsg}`, false);
      showToast(errMsg, { isError: true, duration: 5500 });
    } finally {
      btn.disabled = false;
      btn.textContent = '⚡ API 연결 테스트';
      setLoading(false);
    }
  }

  async function handleTestSheetsApi() {
    const url = $('settingScriptUrl').value.trim();
    const pin = $('settingPin').value.trim();
    const errorMsg = validateSheetsInputs(url, pin);
    if (errorMsg) {
      showInlineResult('sheetsApiTestResult', `❌ ${errorMsg}`, false);
      showToast(errorMsg, { isError: true });
      return;
    }

    const btn = $('btnTestSheetsApi');
    btn.disabled = true;
    btn.textContent = '⚡ 연결 테스트 중...';
    showInlineResult('sheetsApiTestResult', 'Apps Script 서버 및 Gemini AI 연결을 확인하는 중...', null);
    setLoading(true);

    try {
      const res = await SheetsAdapter.testConnection(url, pin);
      const msg = `✅ 연결 성공! (${res.elapsedSec}초 · ${res.model}) — ${res.reply}`;
      showInlineResult('sheetsApiTestResult', msg, true);
      showToast(`서버/AI 연결 성공 (${res.elapsedSec}초)`);
    } catch (err) {
      console.error(err);
      const errMsg = err && err.message ? err.message : '서버 연결 테스트에 실패했습니다.';
      showInlineResult('sheetsApiTestResult', `❌ 연결 실패: ${errMsg}`, false);
      showToast(errMsg, { isError: true, duration: 5500 });
    } finally {
      btn.disabled = false;
      btn.textContent = '⚡ API 연결 테스트';
      setLoading(false);
    }
  }

  function showInlineResult(elementId, message, isSuccess) {
    const el = $(elementId);
    if (!el) return;
    el.textContent = message;
    el.classList.remove('hidden', 'inline-alert-success', 'inline-alert-error');
    if (isSuccess === true) {
      el.classList.add('inline-alert-success');
    } else if (isSuccess === false) {
      el.classList.add('inline-alert-error');
    }
  }

  function clearAiErrorBanner() {
    const banner = $('aiErrorBanner');
    if (banner) {
      banner.textContent = '';
      banner.classList.add('hidden');
    }
  }

  function clearSelectedPhoto() {
    state.pendingImageBase64 = '';
    state.pendingImageMeta = null;
    $('photoPreviewImg').removeAttribute('src');
    $('photoPreviewWrap').classList.add('hidden');
    $('aiLoadingOverlay').classList.add('hidden');
    clearAiErrorBanner();
  }

  async function analyzeBusinessCardImage(dataUrl, { explicitTrigger = false } = {}) {
    const adapter = getActiveAdapter();
    clearAiErrorBanner();

    if (!adapter) {
      showToast('먼저 사용 모드를 설정해 주세요.', { isError: true });
      openSetupModal('local');
      return;
    }

    // 폰 단독 모드에서 API 키 없이 사진만 첨부한 경우: 에러 대신 안내 후 수동 입력 허용
    if (adapter.mode === 'local' && !state.config.geminiApiKey) {
      showToast(
        explicitTrigger
          ? 'AI 인식을 사용하려면 설정 탭에서 Gemini API 키를 입력해 주세요.'
          : '명함 사진이 첨부되었습니다. 정보를 직접 입력해 저장하세요. (설정에서 API 키 등록 시 AI 자동 인식 가능)',
        { duration: 4000 }
      );
      return;
    }

    const overlay = $('aiLoadingOverlay');
    const loadingText = $('aiLoadingText');
    const btnAnalyze = $('btnAnalyzeAI');
    const btnCamera = $('btnCamera');
    const btnGallery = $('btnGallery');

    if (loadingText) loadingText.textContent = 'Gemini AI가 명함을 읽는 중...';
    overlay.classList.remove('hidden');
    btnAnalyze.disabled = true;
    btnCamera.disabled = true;
    btnGallery.disabled = true;
    setLoading(true);

    try {
      const result = await adapter.analyzeCardImage(dataUrl, {
        onFallbackRetry: (status, fallbackModel) => {
          const reason = status === 429 ? '호출 한도 초과' : '서버 혼잡';
          if (loadingText) {
            loadingText.textContent = `${reason}로 대체 모델(${fallbackModel})로 재시도 중...`;
          }
        }
      });

      const extracted = result && result.data ? result.data : result;
      if (!extracted) {
        throw new Error('AI 응답에서 명함 정보를 추출하지 못했습니다.');
      }

      fillFormWithExtractedData(extracted);

      if (adapter.mode === 'demo') {
        showToast('체험 모드: 샘플 AI 인식 결과를 폼에 채웠습니다.');
      } else if (result && result.fallbackUsed && result.fallbackModel) {
        const reason = result.originalStatus === 429 ? '한도 초과' : '서버 혼잡';
        showToast(`${reason}로 대체 모델(${result.fallbackModel})로 자동 인식 완료!`, { duration: 4200 });
      } else {
        showToast('✨ AI 명함 인식이 완료되었습니다! 내용을 확인해 주세요.');
      }
    } catch (err) {
      console.error('AI 명함 인식 오류:', err);
      const errMsg = err && err.message ? err.message : 'AI 명함 인식 중 알 수 없는 오류가 발생했습니다.';
      showInlineResult('aiErrorBanner', `❌ AI 인식 실패: ${errMsg}`, false);
      showToast(errMsg, { isError: true, duration: 5500 });
    } finally {
      if (loadingText) loadingText.textContent = 'Gemini AI가 명함을 읽는 중...';
      overlay.classList.add('hidden');
      btnAnalyze.disabled = false;
      btnCamera.disabled = false;
      btnGallery.disabled = false;
      setLoading(false);
    }
  }

  function fillFormWithExtractedData(data) {
    const normalized = {
      name: data.name,
      company: data.company,
      department: data.department,
      title: data.position || data.title,
      mobile: data.mobile,
      phone: data.phone,
      email: data.email,
      address: data.address,
      handwritingMemo: data.handwritingMemo || data.memo
    };

    const map = {
      name: 'fieldName',
      company: 'fieldCompany',
      department: 'fieldDepartment',
      title: 'fieldTitle',
      mobile: 'fieldMobile',
      phone: 'fieldPhone',
      email: 'fieldEmail',
      address: 'fieldAddress',
      handwritingMemo: 'fieldHandwritingMemo'
    };

    Object.entries(map).forEach(([key, inputId]) => {
      if (normalized[key] !== undefined && normalized[key] !== null && String(normalized[key]).trim() !== '') {
        $(inputId).value = String(normalized[key]).trim();
      }
    });
  }

  // ==========================================================================
  // 9. Card CRUD (Unified via Active Adapter)
  // ==========================================================================
  async function handleCardFormSubmit(e) {
    e.preventDefault();
    const adapter = getActiveAdapter();
    if (!adapter) {
      showToast('먼저 저장 모드를 선택해 주세요.');
      openSetupModal('local');
      return;
    }

    const name = $('fieldName').value.trim();
    if (!name) {
      showToast('이름은 필수 입력 항목입니다.');
      $('fieldName').focus();
      return;
    }

    const cardPayload = {
      id: $('fieldId').value.trim(),
      name,
      company: $('fieldCompany').value.trim(),
      department: $('fieldDepartment').value.trim(),
      title: $('fieldTitle').value.trim(),
      mobile: $('fieldMobile').value.trim(),
      phone: $('fieldPhone').value.trim(),
      email: $('fieldEmail').value.trim(),
      address: $('fieldAddress').value.trim(),
      handwritingMemo: $('fieldHandwritingMemo').value.trim(),
      tags: normalizeTagsString($('fieldTags').value),
      metSource: $('fieldMetSource').value.trim(),
      memo: $('fieldMemo').value.trim(),
      imageFileId: $('fieldImageFileId').value.trim(),
      imageUrl: $('fieldImageUrl').value.trim(),
      hasLocalImage: $('fieldHasLocalImage').value === 'true'
    };

    const btn = $('btnSaveCard');
    btn.disabled = true;
    btn.textContent = cardPayload.id ? '수정 저장 중...' : '명함 저장 중...';
    setLoading(true);

    try {
      const savedCard = await adapter.saveCard(cardPayload, state.pendingImageBase64);

      if (savedCard) {
        const idx = state.cards.findIndex((c) => c.id === savedCard.id);
        if (idx >= 0) {
          state.cards[idx] = savedCard;
        } else {
          state.cards.unshift(savedCard);
        }
        if (adapter.mode === 'sheets') {
          SheetsAdapter.saveCache(state.cards);
        }
      } else {
        state.cards = await adapter.listCards();
      }

      renderAll();
      resetCardForm();
      switchTab('list');

      const suffix = adapter.mode === 'demo' ? ' (체험 모드)' : '';
      showToast((cardPayload.id ? '명함 정보가 수정되었습니다.' : '명함이 저장되었습니다.') + suffix);
    } catch (err) {
      console.error(err);
      showToast(err.message || '명함 저장에 실패했습니다.');
    } finally {
      btn.disabled = false;
      btn.textContent = state.editingCardId ? '수정사항 저장하기' : '명함 저장하기';
      setLoading(false);
    }
  }

  function startEditCard(card) {
    state.editingCardId = card.id;
    $('fieldId').value = card.id || '';
    $('fieldName').value = card.name || '';
    $('fieldCompany').value = card.company || '';
    $('fieldDepartment').value = card.department || '';
    $('fieldTitle').value = card.title || card.position || '';
    $('fieldMobile').value = card.mobile || '';
    $('fieldPhone').value = card.phone || '';
    $('fieldEmail').value = card.email || '';
    $('fieldAddress').value = card.address || '';
    $('fieldHandwritingMemo').value = card.handwritingMemo || '';
    $('fieldTags').value = card.tags || '';
    $('fieldMetSource').value = card.metSource || '';
    $('fieldMemo').value = card.memo || '';
    $('fieldImageFileId').value = card.imageFileId || '';
    $('fieldImageUrl').value = card.imageUrl || '';
    $('fieldHasLocalImage').value = card.hasLocalImage ? 'true' : 'false';

    clearSelectedPhoto();

    $('editTargetLabel').textContent = `${card.name}${card.company ? ' · ' + card.company : ''}`;
    $('editModeBar').classList.remove('hidden');
    $('btnSaveCard').textContent = '수정사항 저장하기';
    switchTab('register');
  }

  function resetCardForm() {
    state.editingCardId = '';
    $('cardForm').reset();
    $('fieldId').value = '';
    $('fieldImageFileId').value = '';
    $('fieldImageUrl').value = '';
    $('fieldHasLocalImage').value = 'false';
    $('editModeBar').classList.add('hidden');
    $('btnSaveCard').textContent = '명함 저장하기';
    clearSelectedPhoto();
  }

  function confirmDeleteCard(card) {
    const desc =
      state.config.mode === 'sheets'
        ? '삭제하면 Google Sheets와 연동된 명함 사진도 함께 정리됩니다.'
        : '이 기기에 저장된 명함과 명함 사진이 함께 삭제됩니다.';
    openConfirmModal(`"${card.name}" 명함을 삭제할까요?`, desc, () => deleteCard(card.id));
  }

  async function deleteCard(id) {
    const adapter = getActiveAdapter();
    if (!adapter) return;

    setLoading(true);
    try {
      await adapter.deleteCard(id);
      state.cards = state.cards.filter((c) => c.id !== id);
      if (adapter.mode === 'sheets') {
        SheetsAdapter.saveCache(state.cards);
      }
      closeModal('detailModal');
      renderAll();
      showToast('명함이 삭제되었습니다.');
    } catch (err) {
      console.error(err);
      showToast(err.message || '명함 삭제에 실패했습니다.');
    } finally {
      setLoading(false);
    }
  }

  // ==========================================================================
  // 10. Rendering: List, Tag Filter, Detail Modal, Photo Viewer
  // ==========================================================================
  function renderAll() {
    renderTagFilterBar();
    renderCardList();
    updateStatsUI();
  }

  function parseTags(tagStr) {
    if (!tagStr) return [];
    return String(tagStr)
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);
  }

  function normalizeTagsString(tagStr) {
    const unique = [];
    parseTags(tagStr).forEach((t) => {
      if (!unique.includes(t)) unique.push(t);
    });
    return unique.join(', ');
  }

  function appendTagToInput(tag) {
    const input = $('fieldTags');
    const existing = parseTags(input.value);
    if (!existing.includes(tag)) {
      existing.push(tag);
      input.value = existing.join(', ');
    }
  }

  function renderTagFilterBar() {
    const bar = $('tagFilterBar');
    const tagCounts = new Map();

    state.cards.forEach((card) => {
      parseTags(card.tags).forEach((tag) => {
        tagCounts.set(tag, (tagCounts.get(tag) || 0) + 1);
      });
    });

    if (state.selectedTag !== 'ALL' && !tagCounts.has(state.selectedTag)) {
      state.selectedTag = 'ALL';
    }

    const sortedTags = Array.from(tagCounts.entries()).sort((a, b) => b[1] - a[1]);
    bar.innerHTML = '';

    const allBtn = document.createElement('button');
    allBtn.type = 'button';
    allBtn.className = `tag-chip ${state.selectedTag === 'ALL' ? 'active' : ''}`;
    allBtn.innerHTML = `전체<span class="chip-count">${state.cards.length}</span>`;
    allBtn.addEventListener('click', () => {
      state.selectedTag = 'ALL';
      renderAll();
    });
    bar.appendChild(allBtn);

    sortedTags.forEach(([tag, count]) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `tag-chip ${state.selectedTag === tag ? 'active' : ''}`;
      btn.innerHTML = `#${escapeHtml(tag)}<span class="chip-count">${count}</span>`;
      btn.addEventListener('click', () => {
        state.selectedTag = state.selectedTag === tag ? 'ALL' : tag;
        renderAll();
      });
      bar.appendChild(btn);
    });
  }

  function getFilteredCards() {
    const q = state.searchQuery.trim().toLowerCase();

    let filtered = state.cards.filter((card) => {
      if (state.selectedTag !== 'ALL') {
        const cardTags = parseTags(card.tags);
        if (!cardTags.includes(state.selectedTag)) return false;
      }

      if (!q) return true;

      const searchable = [
        card.name,
        card.company,
        card.department,
        card.title,
        card.position,
        card.mobile,
        card.phone,
        card.email,
        card.address,
        card.tags,
        card.metSource,
        card.memo,
        card.handwritingMemo
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();

      return searchable.includes(q);
    });

    filtered = [...filtered];
    if (state.sortBy === 'name') {
      filtered.sort((a, b) => (a.name || '').localeCompare(b.name || '', 'ko'));
    } else if (state.sortBy === 'company') {
      filtered.sort((a, b) => (a.company || 'ㅎ').localeCompare(b.company || 'ㅎ', 'ko'));
    } else {
      filtered.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
    }

    return filtered;
  }

  function renderCardList() {
    const listEl = $('cardList');
    const emptyEl = $('emptyState');
    const filtered = getFilteredCards();

    $('listCount').textContent =
      state.searchQuery.trim() || state.selectedTag !== 'ALL'
        ? `검색 결과 ${filtered.length}건 (전체 ${state.cards.length}건)`
        : `총 ${state.cards.length}건`;

    listEl.innerHTML = '';

    if (filtered.length === 0) {
      emptyEl.classList.remove('hidden');
      if (state.cards.length > 0) {
        $('emptyTitle').textContent = '검색 조건에 맞는 명함이 없습니다';
        $('emptyDesc').textContent = '다른 검색어나 태그 필터를 선택해 보세요.';
        $('btnEmptyAdd').classList.add('hidden');
      } else {
        $('emptyTitle').textContent = '등록된 명함이 없습니다';
        $('emptyDesc').textContent = '명함 사진을 찍으면 AI가 자동으로 정보를 입력해 드립니다.';
        $('btnEmptyAdd').classList.remove('hidden');
      }
      return;
    }

    emptyEl.classList.add('hidden');

    const fragment = document.createDocumentFragment();
    filtered.forEach((card) => {
      fragment.appendChild(createCardElement(card));
    });
    listEl.appendChild(fragment);
  }

  function cardHasPhoto(card) {
    const adapter = getActiveAdapter();
    if (adapter) return adapter.hasPhoto(card);
    return Boolean(card.hasLocalImage || card.imageFileId || card.imageUrl || card.localPreviewUrl);
  }

  function createCardElement(card) {
    const article = document.createElement('article');
    article.className = 'biz-card';

    const avatarText = getAvatarInitials(card.name);
    const avatarColor = getAvatarColor(card.company || card.name);
    const callNumber = sanitizeTel(card.mobile || card.phone);
    const smsNumber = sanitizeTel(card.mobile);
    const hasPhoto = cardHasPhoto(card);

    const roleTitle = card.title || card.position || '';
    const subCompany = [card.company, card.department].filter(Boolean).join(' · ');
    const tags = parseTags(card.tags);
    const memoSnippet = [card.handwritingMemo, card.memo].filter(Boolean).join(' / ');

    article.innerHTML = `
      <div class="biz-card-main" role="button" tabindex="0" aria-label="${escapeHtml(card.name)} 상세 보기">
        <div class="card-avatar" style="background:${avatarColor}">${escapeHtml(avatarText)}</div>
        <div class="card-info">
          <div class="card-top-row">
            <span class="card-name">${escapeHtml(card.name || '(이름 없음)')}</span>
            ${roleTitle ? `<span class="card-title-role">${escapeHtml(roleTitle)}</span>` : ''}
          </div>
          ${subCompany ? `<div class="card-company">${escapeHtml(subCompany)}</div>` : ''}
          <div class="card-contact-line">
            ${card.mobile ? `<span>📱 ${escapeHtml(card.mobile)}</span>` : (card.phone ? `<span>☎️ ${escapeHtml(card.phone)}</span>` : '')}
            ${card.email ? `<span>✉️ ${escapeHtml(card.email)}</span>` : ''}
          </div>
          ${(tags.length > 0 || card.metSource) ? `
            <div class="card-pills">
              ${tags.map((t) => `<span class="pill">#${escapeHtml(t)}</span>`).join('')}
              ${card.metSource ? `<span class="pill pill-met">${escapeHtml(card.metSource)}</span>` : ''}
            </div>
          ` : ''}
          ${memoSnippet ? `<div class="card-memo-preview">${escapeHtml(memoSnippet)}</div>` : ''}
        </div>
      </div>

      <div class="card-actions">
        <a class="card-action-btn ${callNumber ? '' : 'disabled'}" href="${callNumber ? `tel:${callNumber}` : '#'}" aria-label="전화 걸기">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/></svg>
          <span>전화</span>
        </a>
        <a class="card-action-btn ${smsNumber ? '' : 'disabled'}" href="${smsNumber ? `sms:${smsNumber}` : '#'}" aria-label="문자 보내기">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>
          <span>문자</span>
        </a>
        <a class="card-action-btn ${card.email ? '' : 'disabled'}" href="${card.email ? `mailto:${encodeURIComponent(card.email)}` : '#'}" aria-label="이메일 보내기">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="20" height="16" x="2" y="4" rx="2"/><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"/></svg>
          <span>메일</span>
        </a>
        <button type="button" class="card-action-btn btn-card-photo ${hasPhoto ? '' : 'disabled'}" aria-label="원본 사진 보기">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="18" x="3" y="3" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/></svg>
          <span>사진</span>
        </button>
        <button type="button" class="card-action-btn btn-card-edit" aria-label="명함 수정">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg>
          <span>수정</span>
        </button>
      </div>
    `;

    const mainArea = article.querySelector('.biz-card-main');
    mainArea.addEventListener('click', () => openDetailModal(card));
    mainArea.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openDetailModal(card);
      }
    });

    if (hasPhoto) {
      article.querySelector('.btn-card-photo').addEventListener('click', () => openPhotoModal(card));
    }
    article.querySelector('.btn-card-edit').addEventListener('click', () => startEditCard(card));

    return article;
  }

  function openDetailModal(card) {
    $('detailName').textContent = card.name || '명함 상세';
    const body = $('detailBody');
    const footer = $('detailFooter');

    const avatarText = getAvatarInitials(card.name);
    const avatarColor = getAvatarColor(card.company || card.name);
    const callNumber = sanitizeTel(card.mobile || card.phone);
    const smsNumber = sanitizeTel(card.mobile);
    const hasPhoto = cardHasPhoto(card);
    const tags = parseTags(card.tags);
    const roleTitle = card.title || card.position || '';

    const rows = [
      { label: '휴대폰', value: card.mobile, copyable: true },
      { label: '회사전화', value: card.phone, copyable: true },
      { label: '이메일', value: card.email, copyable: true },
      { label: '주소', value: card.address, copyable: true },
      { label: '손글씨', value: card.handwritingMemo },
      { label: '만난경로', value: card.metSource },
      { label: '태그', value: tags.map((t) => `#${t}`).join('  ') },
      { label: '개인메모', value: card.memo }
    ].filter((r) => r.value);

    body.innerHTML = `
      <div class="detail-header-card">
        <div class="card-avatar" style="background:${avatarColor}">${escapeHtml(avatarText)}</div>
        <div style="min-width:0;">
          <div style="font-size:18px;font-weight:800;">${escapeHtml(card.name || '')}</div>
          <div style="font-size:14px;color:var(--text-secondary);margin-top:2px;">
            ${escapeHtml([card.company, card.department, roleTitle].filter(Boolean).join(' · ') || '소속 정보 없음')}
          </div>
        </div>
      </div>

      <div class="detail-quick-actions">
        <a class="btn btn-secondary btn-sm ${callNumber ? '' : 'disabled'}" href="${callNumber ? `tel:${callNumber}` : '#'}">📞 전화</a>
        <a class="btn btn-secondary btn-sm ${smsNumber ? '' : 'disabled'}" href="${smsNumber ? `sms:${smsNumber}` : '#'}">💬 문자</a>
        <a class="btn btn-secondary btn-sm ${card.email ? '' : 'disabled'}" href="${card.email ? `mailto:${encodeURIComponent(card.email)}` : '#'}">✉️ 이메일</a>
      </div>

      <div class="detail-list">
        ${rows.map((r, idx) => `
          <div class="detail-row">
            <span class="detail-label">${escapeHtml(r.label)}</span>
            <span class="detail-value">${escapeHtml(r.value)}</span>
            ${r.copyable ? `<button type="button" class="copy-mini-btn" data-copy-idx="${idx}">복사</button>` : ''}
          </div>
        `).join('')}
      </div>
    `;

    body.querySelectorAll('.copy-mini-btn').forEach((btn) => {
      const row = rows[Number(btn.dataset.copyIdx)];
      btn.addEventListener('click', () => copyToClipboard(row.value, `${row.label}이(가) 복사되었습니다.`));
    });

    footer.innerHTML = `
      ${hasPhoto ? `<button type="button" class="btn btn-secondary btn-block" id="btnDetailPhoto">🖼️ 원본 명함 사진 보기</button>` : ''}
      <div class="btn-row">
        <button type="button" class="btn btn-primary" id="btnDetailEdit">수정하기</button>
        <button type="button" class="btn btn-outline-danger" id="btnDetailDelete">삭제</button>
      </div>
    `;

    if (hasPhoto) {
      $('btnDetailPhoto').addEventListener('click', () => openPhotoModal(card));
    }
    $('btnDetailEdit').addEventListener('click', () => {
      closeModal('detailModal');
      startEditCard(card);
    });
    $('btnDetailDelete').addEventListener('click', () => confirmDeleteCard(card));

    $('detailModal').classList.remove('hidden');
  }

  async function openPhotoModal(card) {
    $('photoModalTitle').textContent = `${card.name || '명함'} 원본 사진`;
    const loader = $('photoViewerLoader');
    const loaderText = $('photoViewerLoaderText');
    const imgEl = $('photoViewerImg');
    const errEl = $('photoViewerError');
    const extBtn = $('btnOpenDriveExternal');

    imgEl.classList.add('hidden');
    imgEl.removeAttribute('src');
    errEl.classList.add('hidden');
    loader.classList.remove('hidden');
    loaderText.textContent =
      state.config.mode === 'sheets'
        ? 'Google Drive에서 원본 사진을 불러오는 중...'
        : '저장된 원본 사진을 불러오는 중...';

    if (card.imageUrl && state.config.mode === 'sheets') {
      extBtn.href = card.imageUrl;
      extBtn.classList.remove('hidden');
    } else {
      extBtn.classList.add('hidden');
    }

    $('photoModal').classList.remove('hidden');

    const adapter = getActiveAdapter();
    try {
      const dataUrl = adapter ? await adapter.getCardImageDataUrl(card) : null;
      if (dataUrl) {
        imgEl.src = dataUrl;
        imgEl.classList.remove('hidden');
        loader.classList.add('hidden');
        return;
      }
    } catch (err) {
      console.warn('이미지 불러오기 실패:', err);
    }

    loader.classList.add('hidden');

    // 시트 연동 모드 폴백: Drive thumbnail 시도
    if (state.config.mode === 'sheets' && card.imageFileId) {
      imgEl.onload = () => imgEl.classList.remove('hidden');
      imgEl.onerror = () => errEl.classList.remove('hidden');
      imgEl.src = `https://drive.google.com/thumbnail?id=${encodeURIComponent(card.imageFileId)}&sz=w1200`;
    } else {
      errEl.classList.remove('hidden');
    }
  }

  // ==========================================================================
  // 11. Export (CSV) & Full JSON Backup / Restore (IndexedDB)
  // ==========================================================================
  function exportCardsToCsv() {
    const cardsToExport = getFilteredCards();
    if (cardsToExport.length === 0) {
      showToast('내보낼 명함 데이터가 없습니다.');
      return;
    }

    const headers = [
      '이름', '회사', '부서', '직급', '휴대폰', '회사전화',
      '이메일', '주소', '손글씨메모', '태그', '만난경로', '개인메모', '등록일', '사진URL'
    ];

    const escapeCsv = (val) => {
      const str = String(val ?? '').replace(/\r?\n/g, ' ');
      if (/[",]/.test(str)) {
        return `"${str.replace(/"/g, '""')}"`;
      }
      return str;
    };

    const lines = [headers.join(',')];
    cardsToExport.forEach((c) => {
      lines.push([
        c.name, c.company, c.department, c.title || c.position || '', c.mobile, c.phone,
        c.email, c.address, c.handwritingMemo, c.tags, c.metSource, c.memo,
        c.createdAt ? c.createdAt.slice(0, 10) : '',
        c.imageUrl || (c.hasLocalImage ? '(폰 저장 이미지)' : '')
      ].map(escapeCsv).join(','));
    });

    // UTF-8 BOM 추가하여 Excel 한글 깨짐 방지
    const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    const today = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    triggerBlobDownload(blob, `내_명함목록_${today}.csv`);
    showToast(`명함 ${cardsToExport.length}건을 CSV 파일로 다운로드했습니다.`);
  }

  async function exportLocalJsonBackup() {
    setLoading(true);
    try {
      const allCards = await LocalDb.exportAllWithImages();
      if (allCards.length === 0) {
        showToast('폰 저장소(IndexedDB)에 백업할 명함이 없습니다.');
        return;
      }

      const backupPayload = {
        app: 'my-card-app',
        version: 2,
        exportedAt: new Date().toISOString(),
        mode: 'local',
        cardCount: allCards.length,
        presets: {
          tags: [...state.presets.tags],
          metSources: [...state.presets.metSources]
        },
        cards: allCards
      };

      const blob = new Blob([JSON.stringify(backupPayload, null, 2)], {
        type: 'application/json;charset=utf-8;'
      });
      const today = new Date().toISOString().slice(0, 10).replace(/-/g, '');
      triggerBlobDownload(blob, `내_명함관리_전체백업_${today}.json`);

      const imgCount = allCards.filter((c) => Boolean(c.imageDataUrl)).length;
      showToast(`전체 백업 완료! 명함 ${allCards.length}건(사진 ${imgCount}장·프리셋 포함)이 저장되었습니다.`);
    } catch (err) {
      console.error(err);
      showToast(err.message || 'JSON 백업 파일 생성에 실패했습니다.');
    } finally {
      setLoading(false);
    }
  }

  async function handleJsonRestoreSelected(e) {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;

    setLoading(true);
    try {
      const text = await file.text();
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new Error('올바른 JSON 백업 파일이 아닙니다.');
      }

      const backupCards = Array.isArray(parsed) ? parsed : parsed && Array.isArray(parsed.cards) ? parsed.cards : null;
      const backupPresets = parsed && !Array.isArray(parsed) && parsed.presets && typeof parsed.presets === 'object'
        ? parsed.presets
        : null;

      if ((!backupCards || backupCards.length === 0) && !backupPresets) {
        throw new Error('백업 파일에 복원할 명함 또는 프리셋 데이터가 없습니다.');
      }

      let result = { added: 0, updated: 0 };
      if (backupCards && backupCards.length > 0) {
        result = await LocalDb.mergeBackupCards(backupCards);
      }

      // 프리셋(태그 / 만난 경로)도 중복 없이 기존 목록과 병합 복원
      let presetsRestored = false;
      if (backupPresets) {
        if (Array.isArray(backupPresets.tags)) {
          backupPresets.tags.forEach((t) => {
            const val = String(t || '').trim();
            if (val && !state.presets.tags.includes(val)) state.presets.tags.push(val);
          });
          presetsRestored = true;
        }
        if (Array.isArray(backupPresets.metSources)) {
          backupPresets.metSources.forEach((m) => {
            const val = String(m || '').trim();
            if (val && !state.presets.metSources.includes(val)) state.presets.metSources.push(val);
          });
          presetsRestored = true;
        }
        if (presetsRestored) {
          savePresetsToStorage();
        }
      }

      // 현재 체험 모드였다면 폰 단독 모드로 자동 전환하여 복원된 데이터 바로 표시
      if (state.config.mode !== 'local') {
        state.config.mode = 'local';
        state.settingsTabMode = 'local';
        persistConfig();
      }

      setLastSyncedNow();
      await loadCardsForActiveMode({ silent: true });
      const presetNote = presetsRestored ? ' · 프리셋 병합 완료' : '';
      showToast(`복원 완료! 신규 ${result.added}건 추가, ${result.updated}건 업데이트${presetNote}`);
    } catch (err) {
      console.error(err);
      showToast(err.message || '백업 복원에 실패했습니다.');
    } finally {
      setLoading(false);
    }
  }

  function triggerBlobDownload(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // ==========================================================================
  // 12. Utilities
  // ==========================================================================
  function generateId() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') {
      return window.crypto.randomUUID();
    }
    return 'card-' + Date.now() + '-' + Math.random().toString(36).slice(2, 10);
  }

  function openConfirmModal(title, message, onConfirm) {
    $('confirmTitle').textContent = title;
    $('confirmMessage').textContent = message;
    state.confirmCallback = onConfirm;
    $('confirmModal').classList.remove('hidden');
  }

  function closeModal(modalId) {
    const el = $(modalId);
    if (el) el.classList.add('hidden');
  }

  let toastTimer = null;
  function showToast(message, { isError = false, duration = 3000 } = {}) {
    const toast = $('toast');
    toast.textContent = message;
    toast.classList.toggle('toast-error', Boolean(isError));
    toast.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toast.classList.add('hidden');
    }, duration);
  }

  async function copyToClipboard(text, successMsg) {
    try {
      await navigator.clipboard.writeText(text);
      showToast(successMsg || '복사되었습니다.');
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      showToast(successMsg || '복사되었습니다.');
    }
  }

  function sanitizeTel(phoneStr) {
    if (!phoneStr) return '';
    return String(phoneStr).replace(/[^0-9+*#]/g, '');
  }

  function getAvatarInitials(name) {
    const clean = (name || '').trim();
    if (!clean) return '?';
    if (/^[가-힣]{2,4}$/.test(clean)) {
      return clean.length >= 3 ? clean.slice(1, 3) : clean;
    }
    return clean.slice(0, 2).toUpperCase();
  }

  function getAvatarColor(seed) {
    const str = String(seed || 'card');
    let hash = 0;
    for (let i = 0; i < str.length; i++) {
      hash = str.charCodeAt(i) + ((hash << 5) - hash);
    }
    return AVATAR_PALETTE[Math.abs(hash) % AVATAR_PALETTE.length];
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }
})();
