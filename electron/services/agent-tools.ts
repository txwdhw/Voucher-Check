import { getRuntimeMcpServerConfig } from '../ipc/settings-ipc.js';
import { callRemoteMcpTool } from './mcp-client.js';

export type ToolResult =
  | {
      handled: true;
      answer: string;
      toolName: string;
      synthesize?: boolean;
    }
  | {
      handled: false;
    };

type AgentTool = {
  name: string;
  canHandle: (prompt: string) => boolean;
  run: (prompt: string) => Promise<string> | string;
};

type GeoResult = {
  results?: Array<{
    name: string;
    country?: string;
    admin1?: string;
    latitude: number;
    longitude: number;
    timezone?: string;
  }>;
};

type NominatimResult = Array<{
  display_name: string;
  lat: string;
  lon: string;
}>;

type WeatherResult = {
  current?: {
    time: string;
    temperature_2m: number;
    apparent_temperature: number;
    relative_humidity_2m: number;
    precipitation: number;
    weather_code: number;
    wind_speed_10m: number;
  };
  current_units?: Record<string, string>;
  daily?: {
    time: string[];
    temperature_2m_max: number[];
    temperature_2m_min: number[];
    precipitation_probability_max: number[];
    weather_code: number[];
  };
};

const knownLocations: Record<string, { name: string; latitude: number; longitude: number; timezone: string }> = {
  广州: { name: '广州', latitude: 23.1291, longitude: 113.2644, timezone: 'Asia/Shanghai' },
  广州市: { name: '广州', latitude: 23.1291, longitude: 113.2644, timezone: 'Asia/Shanghai' },
  娄底: { name: '娄底', latitude: 27.7186, longitude: 112.0015, timezone: 'Asia/Shanghai' },
  娄底市: { name: '娄底', latitude: 27.7186, longitude: 112.0015, timezone: 'Asia/Shanghai' },
  深圳: { name: '深圳', latitude: 22.5431, longitude: 114.0579, timezone: 'Asia/Shanghai' },
  北京: { name: '北京', latitude: 39.9042, longitude: 116.4074, timezone: 'Asia/Shanghai' },
  上海: { name: '上海', latitude: 31.2304, longitude: 121.4737, timezone: 'Asia/Shanghai' },
  东京: { name: '东京', latitude: 35.6762, longitude: 139.6503, timezone: 'Asia/Tokyo' },
  Tokyo: { name: '东京', latitude: 35.6762, longitude: 139.6503, timezone: 'Asia/Tokyo' },
  London: { name: '伦敦', latitude: 51.5072, longitude: -0.1276, timezone: 'Europe/London' },
  伦敦: { name: '伦敦', latitude: 51.5072, longitude: -0.1276, timezone: 'Europe/London' },
  'New York': { name: '纽约', latitude: 40.7128, longitude: -74.006, timezone: 'America/New_York' },
  纽约: { name: '纽约', latitude: 40.7128, longitude: -74.006, timezone: 'America/New_York' }
};

const pinyinAliases: Record<string, string> = {
  娄底: 'Loudi',
  娄底市: 'Loudi',
  广州: 'Guangzhou',
  广州市: 'Guangzhou',
  深圳: 'Shenzhen',
  北京: 'Beijing',
  上海: 'Shanghai',
  东京: 'Tokyo',
  伦敦: 'London',
  纽约: 'New York'
};

const tools: AgentTool[] = [
  {
    name: 'weather',
    canHandle: (prompt) => /天气|气温|温度|下雨|降雨|湿度|风速|穿什么|weather|forecast|temperature/i.test(prompt),
    run: getWeatherAnswer
  },
  {
    name: 'datetime',
    canHandle: (prompt) => /今天几号|今天日期|现在几点|当前时间|星期几|今天星期/.test(prompt),
    run: getDateTimeAnswer
  },
  {
    name: 'calculator',
    canHandle: (prompt) => /计算|算一下|等于多少|[\d\s][+\-*/()%][\d\s]/.test(prompt) && extractMathExpression(prompt) !== null,
    run: getCalculationAnswer
  },
  {
    name: 'webpage',
    canHandle: (prompt) => extractUrl(prompt) !== null,
    run: readWebPage
  },
  {
    name: 'web-search',
    canHandle: (prompt) => /搜索|搜一下|查一下|网上查|联网查|最新|新闻|资料|是什么情况/.test(prompt),
    run: searchWeb
  }
];

export async function runAgentTool(prompt: string): Promise<ToolResult> {
  for (const tool of tools) {
    if (!tool.canHandle(prompt)) {
      continue;
    }

    return {
      handled: true,
      toolName: tool.name,
      answer: await runToolSafely(tool, prompt),
      synthesize: tool.name === 'web-search' || tool.name === 'webpage'
    };
  }

  return { handled: false };
}

async function runToolSafely(tool: AgentTool, prompt: string) {
  try {
    return await tool.run(prompt);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return `工具 ${tool.name} 执行失败：${message}`;
  }
}

async function getWeatherAnswer(prompt: string) {
  const locationQuery = extractLocation(prompt);
  const mcpAnswer = await tryWeatherMcp(prompt, locationQuery);
  if (mcpAnswer) {
    return mcpAnswer;
  }

  const location = knownLocations[locationQuery] ?? (await geocodeLocation(locationQuery));
  const weather = await fetchWeather(location.latitude, location.longitude, location.timezone);
  const current = weather.current;

  if (!current) {
    throw new Error('天气服务没有返回当前天气。');
  }

  const todayIndex = weather.daily?.time?.[0] ? 0 : -1;
  const maxTemp = todayIndex >= 0 ? weather.daily?.temperature_2m_max[todayIndex] : undefined;
  const minTemp = todayIndex >= 0 ? weather.daily?.temperature_2m_min[todayIndex] : undefined;
  const rainProbability = todayIndex >= 0 ? weather.daily?.precipitation_probability_max[todayIndex] : undefined;
  const dailyCode = todayIndex >= 0 ? weather.daily?.weather_code[todayIndex] : current.weather_code;
  const tempUnit = weather.current_units?.temperature_2m ?? '°C';
  const windUnit = weather.current_units?.wind_speed_10m ?? 'km/h';
  const tempRange =
    maxTemp === undefined || minTemp === undefined
      ? ''
      : `，今日气温约 ${Math.round(minTemp)}-${Math.round(maxTemp)}${tempUnit}`;
  const rainText = rainProbability === undefined ? '' : `，今日最高降雨概率 ${rainProbability}%`;

  return [
    `${location.name}今天${weatherCodeLabel(dailyCode)}。`,
    `当前气温 ${Math.round(current.temperature_2m)}${tempUnit}，体感 ${Math.round(current.apparent_temperature)}${tempUnit}，湿度 ${current.relative_humidity_2m}%${tempRange}${rainText}。`,
    `当前风速 ${Math.round(current.wind_speed_10m)} ${windUnit}。数据更新时间：${formatWeatherTime(current.time)}。`
  ].join('\n');
}

async function tryWeatherMcp(prompt: string, location: string) {
  const server = await getRuntimeMcpServerConfig('weather');
  if (!server) {
    return null;
  }

  try {
    const answer = await callRemoteMcpTool(server, server.toolName, {
      location,
      query: prompt,
      units: 'metric',
      language: 'zh-CN'
    });
    return answer ? `来自 ${server.name}：\n${answer}` : null;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return `天气 MCP 调用失败，已切换到内置天气源。\n失败原因：${message}\n\n${await getFallbackWeatherAnswer(location)}`;
  }
}

async function getFallbackWeatherAnswer(locationQuery: string) {
  const location = knownLocations[locationQuery] ?? (await geocodeLocation(locationQuery));
  const weather = await fetchWeather(location.latitude, location.longitude, location.timezone);
  const current = weather.current;
  if (!current) {
    throw new Error('天气服务没有返回当前天气。');
  }
  const tempUnit = weather.current_units?.temperature_2m ?? '°C';
  return `${location.name}当前${weatherCodeLabel(current.weather_code)}，气温 ${Math.round(current.temperature_2m)}${tempUnit}，湿度 ${current.relative_humidity_2m}%，风速 ${Math.round(current.wind_speed_10m)} ${weather.current_units?.wind_speed_10m ?? 'km/h'}。`;
}

function getDateTimeAnswer() {
  return `当前时间：${new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    dateStyle: 'full',
    timeStyle: 'medium'
  }).format(new Date())}。`;
}

function getCalculationAnswer(prompt: string) {
  const expression = extractMathExpression(prompt);
  if (!expression) {
    throw new Error('没有识别到可计算的表达式。');
  }

  const result = Function(`"use strict"; return (${expression});`)() as unknown;
  if (typeof result !== 'number' || !Number.isFinite(result)) {
    throw new Error('计算结果不是有效数字。');
  }

  return `${expression} = ${Number.isInteger(result) ? result : Number(result.toFixed(8))}`;
}

async function readWebPage(prompt: string) {
  const urlText = extractUrl(prompt);
  if (!urlText) {
    throw new Error('没有识别到网址。');
  }

  const response = await fetch(urlText, { headers: { 'User-Agent': 'VoucherAI/0.1' } });
  if (!response.ok) {
    throw new Error(`网页读取失败：HTTP ${response.status}`);
  }

  const contentType = response.headers.get('content-type') ?? '';
  const text = await response.text();
  if (!contentType.includes('text/html')) {
    return `已读取 ${urlText}，内容类型：${contentType || 'unknown'}，前 1200 字：\n${text.slice(0, 1200)}`;
  }

  const title = extractTitle(text);
  const plainText = htmlToText(text).slice(0, 2400);
  return [`网页：${urlText}`, title ? `标题：${title}` : '', `正文摘录：\n${plainText}`].filter(Boolean).join('\n\n');
}

async function searchWebByQuery(query: string) {
  const results = await searchDuckDuckGo(query);
  if (!results.length) {
    return `没有搜索到可用结果。查询词：${query}`;
  }
  return formatSearchResults(query, results);
}

export async function searchWeb(prompt: string, explicitQuery?: string) {
  const query = explicitQuery || extractSearchQuery(prompt);

  // 1. OneSearch MCP (stdio) — 多引擎聚合，最优先
  const mcpResult = await tryOneSearchMcp(query);
  if (mcpResult) return mcpResult;

  // 2. Bing REST API — 官方接口，需 Azure Key，国内可用
  const bingApiResult = await tryBingApi(query);
  if (bingApiResult) return bingApiResult;

  // 3. Bing HTML 抓取 — 免费无需 Key
  const bingHtmlResults = await searchBingHtml(query).catch(() => []);
  if (bingHtmlResults.length) {
    return formatSearchResults(query, bingHtmlResults);
  }

  // 4. DuckDuckGo — 最终回退
  const ddgResults = await searchDuckDuckGo(query).catch(() => []);
  if (ddgResults.length) {
    return formatSearchResults(query, ddgResults);
  }

  return `没有搜索到可用结果。查询词：${query}`;
}

async function tryOneSearchMcp(query: string) {
  const server = await getRuntimeMcpServerConfig('one-search');
  if (!server) return null;
  try {
    const raw = await callRemoteMcpTool(server, server.toolName || undefined, { query, count: 5 });
    return raw ? `联网搜索结果（OneSearch）：${query}\n${raw}` : null;
  } catch { return null; }
}

async function tryBingApi(query: string) {
  const server = await getRuntimeMcpServerConfig('bing-search');
  if (!server || !server.enabled || !server.authToken) return null;
  try {
    const url = new URL(server.url || 'https://api.bing.microsoft.com/v7.0/search');
    url.searchParams.set('q', query);
    url.searchParams.set('count', '5');
    url.searchParams.set('mkt', 'zh-CN');
    url.searchParams.set('textFormat', 'Raw');

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const response = await fetch(url.toString(), {
      signal: controller.signal,
      headers: { 'Ocp-Apim-Subscription-Key': server.authToken, Accept: 'application/json' }
    });
    clearTimeout(timer);

    if (!response.ok) return null;
    const data = (await response.json()) as { webPages?: { value?: Array<{ name: string; url: string; snippet: string }> } };
    const pages = data.webPages?.value ?? [];
    if (!pages.length) return null;

    const results = pages.map(p => ({ title: p.name, snippet: p.snippet, url: p.url }));
    return `联网搜索结果（Bing API）：${query}\n${formatSearchResults(query, results)}`;
  } catch { return null; }
}

function formatSearchResults(query: string, results: Array<{ title: string; snippet: string; url: string }>) {
  return [
    `搜索词：${query}`,
    ...results.slice(0, 6).map((result, index) =>
      `${index + 1}. **[${result.title}](${result.url})**\n   ${result.snippet || ''}`
    )
  ].join('\n\n');
}

async function geocodeLocation(query: string) {
  const candidates = buildLocationCandidates(query);

  for (const candidate of candidates) {
    const result = await geocodeWithOpenMeteo(candidate).catch(() => null);
    if (result) {
      return result;
    }
  }

  for (const candidate of candidates) {
    const result = await geocodeWithNominatim(candidate).catch(() => null);
    if (result) {
      return result;
    }
  }

  throw new Error(`没有找到城市：${query}`);
}

function buildLocationCandidates(query: string) {
  const trimmed = query.trim();
  const withoutSuffix = trimmed.replace(/[市县区]$/, '');
  const candidates = [
    trimmed,
    withoutSuffix,
    `${withoutSuffix}市`,
    `${withoutSuffix}, 中国`,
    `${withoutSuffix}市, 中国`,
    pinyinAliases[trimmed],
    pinyinAliases[withoutSuffix],
    pinyinAliases[trimmed] ? `${pinyinAliases[trimmed]}, China` : '',
    pinyinAliases[withoutSuffix] ? `${pinyinAliases[withoutSuffix]}, China` : ''
  ].filter(Boolean) as string[];

  return Array.from(new Set(candidates));
}

async function geocodeWithOpenMeteo(query: string) {
  const url = new URL('https://geocoding-api.open-meteo.com/v1/search');
  url.searchParams.set('name', query);
  url.searchParams.set('count', '1');
  url.searchParams.set('language', 'zh');
  url.searchParams.set('format', 'json');

  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`地理编码失败：HTTP ${response.status}`);
  }

  const data = (await response.json()) as GeoResult;
  const result = data.results?.[0];
  if (!result) {
    return null;
  }

  return {
    name: [result.admin1, result.name].filter(Boolean).join(' '),
    latitude: result.latitude,
    longitude: result.longitude,
    timezone: result.timezone ?? 'auto'
  };
}

async function geocodeWithNominatim(query: string) {
  const url = new URL('https://nominatim.openstreetmap.org/search');
  url.searchParams.set('q', query);
  url.searchParams.set('format', 'jsonv2');
  url.searchParams.set('limit', '1');
  url.searchParams.set('accept-language', 'zh-CN,zh,en');

  const response = await fetch(url, {
    headers: { 'User-Agent': 'VoucherAI/0.1 geocoder' }
  });
  if (!response.ok) {
    throw new Error(`Nominatim 地理编码失败：HTTP ${response.status}`);
  }

  const data = (await response.json()) as NominatimResult;
  const result = data[0];
  if (!result) {
    return null;
  }

  return {
    name: result.display_name.split(',').slice(0, 2).join(','),
    latitude: Number(result.lat),
    longitude: Number(result.lon),
    timezone: 'auto'
  };
}

async function fetchWeather(latitude: number, longitude: number, timezone: string) {
  const url = new URL('https://api.open-meteo.com/v1/forecast');
  url.searchParams.set('latitude', String(latitude));
  url.searchParams.set('longitude', String(longitude));
  url.searchParams.set('timezone', timezone);
  url.searchParams.set(
    'current',
    'temperature_2m,relative_humidity_2m,apparent_temperature,precipitation,weather_code,wind_speed_10m'
  );
  url.searchParams.set(
    'daily',
    'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max'
  );
  url.searchParams.set('forecast_days', '1');

  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`天气查询失败：HTTP ${response.status}`);
  }

  return (await response.json()) as WeatherResult;
}

async function searchDuckDuckGo(query: string) {
  const instantResults = await searchDuckDuckGoInstant(query).catch(() => []);
  if (instantResults.length) {
    return instantResults;
  }
  return searchBingHtml(query);
}

async function searchDuckDuckGoInstant(query: string) {
  const url = new URL('https://api.duckduckgo.com/');
  url.searchParams.set('q', query);
  url.searchParams.set('format', 'json');
  url.searchParams.set('no_redirect', '1');
  url.searchParams.set('no_html', '1');
  url.searchParams.set('kl', 'cn-zh');

  const response = await fetch(url, { headers: { 'User-Agent': 'VoucherAI/0.1' } });
  if (!response.ok) {
    throw new Error(`搜索失败：HTTP ${response.status}`);
  }

  const data = (await response.json()) as {
    AbstractText?: string;
    AbstractURL?: string;
    Heading?: string;
    RelatedTopics?: Array<{
      Text?: string;
      FirstURL?: string;
      Topics?: Array<{ Text?: string; FirstURL?: string }>;
    }>;
  };

  const results: Array<{ title: string; snippet: string; url: string }> = [];
  if (data.AbstractText && data.AbstractURL) {
    results.push({ title: data.Heading || query, snippet: data.AbstractText, url: data.AbstractURL });
  }
  for (const topic of data.RelatedTopics ?? []) {
    if (topic.Text && topic.FirstURL) {
      results.push(splitDuckTopic(topic.Text, topic.FirstURL));
    }
    for (const nested of topic.Topics ?? []) {
      if (nested.Text && nested.FirstURL) {
        results.push(splitDuckTopic(nested.Text, nested.FirstURL));
      }
    }
  }

  return dedupeResults(results);
}

async function searchBingHtml(query: string) {
  const response = await fetch(`https://www.bing.com/search?q=${encodeURIComponent(query)}&setlang=zh-CN&cc=CN`, {
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
    }
  });
  if (!response.ok) {
    throw new Error(`Bing HTTP ${response.status}`);
  }

  const html = await response.text();

  const results: Array<{ title: string; snippet: string; url: string }> = [];
  const seen = new Set<string>();

  // 策略 1：Bing 经典 b_algo 结构
  const items = html.match(/<li class="b_algo"[\s\S]*?<\/li>/gi) ?? [];
  for (const item of items) {
    const linkMatch = item.match(/<a[^>]+href="(https?:\/\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
    if (!linkMatch?.[1] || seen.has(linkMatch[1])) continue;
    seen.add(linkMatch[1]);
    const snippet = (item.match(/<p[^>]*>([\s\S]*?)<\/p>/i)?.[1] ?? '').replace(/<[^>]+>/g, '');
    results.push({
      title: htmlToText(linkMatch[2]).slice(0, 120),
      snippet: htmlToText(snippet || linkMatch[2]).slice(0, 260),
      url: linkMatch[1]
    });
  }

  // 策略 2：宽松匹配——任意 h2 里的搜索结果链接（Bing 新版可能用不同结构）
  if (results.length < 3) {
    const loosePattern = /<h2[^>]*>\s*<a\s+href="(https?:\/\/[^"]+)"[^>]*>([\s\S]*?)<\/a>\s*<\/h2>/gi;
    let match;
    while ((match = loosePattern.exec(html)) !== null) {
      if (seen.has(match[1])) continue;
      seen.add(match[1]);
      results.push({
        title: htmlToText(match[2]).slice(0, 120),
        snippet: htmlToText(match[2]),
        url: match[1]
      });
    }
  }

  return results;
}

function extractLocation(prompt: string) {
  for (const location of Object.keys(knownLocations)) {
    if (prompt.includes(location)) {
      return location;
    }
  }

  const patterns = [
    /(?:今天|明天|后天)?([\u4e00-\u9fa5·]{2,12})(?:的)?天气/,
    /([\u4e00-\u9fa5·]{2,12})(?:天气|气温|温度|下雨|降雨)/,
    /weather\s+(?:in\s+)?([a-zA-Z\s.'-]{2,60})/i
  ];
  for (const pattern of patterns) {
    const match = prompt.match(pattern);
    if (match?.[1]) {
      return match[1].trim();
    }
  }

  return '广州';
}

function extractMathExpression(prompt: string) {
  const normalized = prompt
    .replace(/×/g, '*')
    .replace(/÷/g, '/')
    .replace(/（/g, '(')
    .replace(/）/g, ')')
    .replace(/，/g, ',');
  const match = normalized.match(/[-+*/().%\d\s]{3,}/);
  const expression = match?.[0]?.trim();
  if (!expression || !/^[\d+\-*/().%\s]+$/.test(expression)) {
    return null;
  }
  return expression;
}

function extractUrl(prompt: string) {
  const match = prompt.match(/https?:\/\/[^\s，。？！]+/i);
  return match?.[0] ?? null;
}

function extractSearchQuery(prompt: string) {
  return prompt
    .replace(/请?帮?我?(搜索|搜一下|查一下|查一查|网上查|联网查|检索|找一下)/g, '')
    .replace(/最新的?/g, '最新')
    .trim()
    .slice(0, 120);
}

function splitDuckTopic(text: string, url: string) {
  const [title, ...rest] = text.split(' - ');
  return { title: title || text.slice(0, 40), snippet: rest.join(' - ') || text, url };
}

function dedupeResults(results: Array<{ title: string; snippet: string; url: string }>) {
  const seen = new Set<string>();
  return results.filter((result) => {
    if (seen.has(result.url)) {
      return false;
    }
    seen.add(result.url);
    return true;
  });
}

function extractTitle(html: string) {
  return decodeHtml(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.trim() ?? '');
}

function htmlToText(html: string) {
  return decodeHtml(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  );
}

function decodeHtml(value: string) {
  return value
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function weatherCodeLabel(code: number | undefined) {
  if (code === undefined) {
    return '天气情况暂不明确';
  }
  if (code === 0) {
    return '晴';
  }
  if ([1, 2, 3].includes(code)) {
    return '多云';
  }
  if ([45, 48].includes(code)) {
    return '有雾';
  }
  if ([51, 53, 55, 56, 57].includes(code)) {
    return '有毛毛雨';
  }
  if ([61, 63, 65, 66, 67, 80, 81, 82].includes(code)) {
    return '有雨';
  }
  if ([71, 73, 75, 77, 85, 86].includes(code)) {
    return '有雪';
  }
  if ([95, 96, 99].includes(code)) {
    return '有雷雨';
  }
  return '天气有变化';
}

function formatWeatherTime(value: string) {
  return value.replace('T', ' ');
}

// ── 财税专属工具（供 LLM Function Calling 使用）──

export type TaxToolContext = {
  clientName?: string;
  industry?: string;
  taxpayerType?: string;
  reportFindings?: Array<{
    rule_id: string; rule_name: string; severity: string;
    voucher_no?: string; account_name?: string;
    evidence?: string[]; recommendation?: string;
    status?: string; finding_id?: string;
  }>;
  voucherLines?: Array<{
    voucher_no: string; account_name: string;
    debit: number; credit: number; summary: string;
  }>;
};

let _taxContext: TaxToolContext = {};
let _dataSnapshotPath: string = '';

export function setTaxToolContext(ctx: TaxToolContext) {
  _taxContext = ctx;
}

export function setDataSnapshotPath(path: string) {
  _dataSnapshotPath = path;
}

// ── OpenAI Function Calling 兼容的工具定义 ──

export const TAX_TOOL_DEFINITIONS = [
  {
    type: 'function' as const,
    function: {
      name: 'search_tax_policy',
      description: '搜索最新的中国财税政策、税率变化、优惠延续等。用于回答关于税收优惠政策、税率调整、申报规则等需要最新政策的问题。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '政策搜索关键词，如"小微企业所得税优惠2025"' }
        },
        required: ['query']
      }
    }
  },
  {
    type: 'function' as const,
    function: {
      name: 'calculate_tax',
      description: '根据收入/成本金额和纳税人类型计算应缴税额（增值税、企业所得税、附加税）。',
      parameters: {
        type: 'object',
        properties: {
          tax_type: { type: 'string', enum: ['vat', 'income_tax', 'surtax'], description: '税种' },
          amount: { type: 'number', description: '计税基础金额（元）' },
          rate: { type: 'string', description: '适用税率或征收率，如"13%"或"3%"' }
        },
        required: ['tax_type', 'amount']
      }
    }
  },
  {
    type: 'function' as const,
    function: {
      name: 'check_voucher',
      description: '查询指定凭证号的完整分录明细，用于核实凭证的具体内容。',
      parameters: {
        type: 'object',
        properties: {
          voucher_no: { type: 'string', description: '凭证号，如"记-001"或"记-202601-128"' }
        },
        required: ['voucher_no']
      }
    }
  },
  {
    type: 'function' as const,
    function: {
      name: 'query_finding',
      description: '按规则ID/凭证号/科目名称查询当前检查报告中的finding详情。',
      parameters: {
        type: 'object',
        properties: {
          rule_id: { type: 'string', description: '规则ID，如"L2-TAX-G-001"' },
          voucher_no: { type: 'string', description: '凭证号' },
          account_name: { type: 'string', description: '科目名称' }
        }
      }
    }
  },
  {
    type: 'function' as const,
    function: {
      name: 'get_accounting_guidance',
      description: '获取特定会计事项的处理指导（分录模板、科目选择、准则依据）。',
      parameters: {
        type: 'object',
        properties: {
          scenario: { type: 'string', description: '会计场景，如"固定资产折旧计提""月末增值税结转""红字冲销处理"' }
        },
        required: ['scenario']
      }
    }
  },
  {
    type: 'function' as const,
    function: {
      name: 'list_exemptions',
      description: '查询当前客户的所有豁免记录，了解哪些finding已被豁免及豁免原因。',
      parameters: { type: 'object', properties: {}, required: [] }
    }
  },
  {
    type: 'function' as const,
    function: {
      name: 'compare_periods',
      description: '对比当前期间和上期的数据变化（收入、成本、税费、往来等主要科目的变动）。',
      parameters: { type: 'object', properties: {}, required: [] }
    }
  },
  {
    type: 'function' as const,
    function: {
      name: 'generate_report_section',
      description: '生成指定类型的报告章节（如改进清单、风险分析、税务合规总结等），用于辅助撰写正式检查报告。',
      parameters: {
        type: 'object',
        properties: {
          section_type: { type: 'string', enum: ['improvement', 'risk_analysis', 'tax_summary', 'executive_summary'], description: '报告章节类型' }
        },
        required: ['section_type']
      }
    }
  },
  {
    type: 'function' as const,
    function: {
      name: 'create_exemption',
      description: '为用户确认要豁免的finding创建豁免记录（需用户二次确认后执行）。',
      parameters: {
        type: 'object',
        properties: {
          finding_id: { type: 'string', description: '要豁免的Finding ID' },
          reason: { type: 'string', description: '豁免原因' },
          operator: { type: 'string', description: '操作人' }
        },
        required: ['finding_id', 'reason']
      }
    }
  },
  {
    type: 'function' as const,
    function: {
      name: 'web_search',
      description: '搜索互联网获取最新信息。用于查询实时新闻、政策变化、行业动态、市场数据等需要联网才能获取的内容。返回搜索结果摘要和链接。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '搜索关键词，用中文描述要搜索的内容' }
        },
        required: ['query']
      }
    }
  },
  {
    type: 'function' as const,
    function: {
      name: 'search_file_content',
      description: '【首选工具】在用户上传的所有Excel/CSV文件中全文搜索关键词。当你需要查找某个科目、凭证号、金额、摘要、公司名称等任何信息时，优先使用此工具。它会返回匹配的行及所属文件/Sheet名称。适用于：查找特定科目余额、某个凭证的分录、某笔金额出现在哪些文件、某公司某月的明细等。',
      parameters: {
        type: 'object',
        properties: {
          keyword: { type: 'string', description: '搜索关键词，如科目名称"库存现金"、凭证号"记-001"、公司名"甲公司"、摘要关键词"采购"等。支持部分匹配。留空则返回文件清单。' },
          file_filter: { type: 'string', description: '按文件名过滤，如"资产负债表"只搜资产负债表。留空则搜所有文件。' },
          top_n: { type: 'integer', description: '返回结果数上限，默认20，最大100。' }
        },
        required: []
      }
    }
  },
  {
    type: 'function' as const,
    function: {
      name: 'query_financial_data',
      description: '查询已导入的结构化财务数据：科目余额表（balance）、凭证明细（voucher）、文件清单（files）、预计算汇总（summary-含资产/负债/权益总计+Top20科目）。支持按科目编码前缀过滤、模糊搜索、求和、排序等聚合操作。适用于聚合计算类查询，如"应收账款期末余额合计"、"所有资产类科目明细"、"本月发生额最大的10个科目"。注意：如需全文搜索原始文件内容，请使用 search_file_content。',
      parameters: {
        type: 'object',
        properties: {
          source: {
            type: 'string',
            enum: ['summary', 'balance', 'voucher', 'files'],
            description: '数据源：summary=预计算汇总(资产/负债/权益总计+Top20科目,最快), balance=科目余额表, voucher=凭证行, files=上传文件清单'
          },
          search: {
            type: 'string',
            description: '搜索关键词,模糊匹配科目名称/编码/凭证号/摘要,空字符串=不搜索'
          },
          filter_code_prefix: {
            type: 'string',
            description: '按科目编码前缀过滤。如"1"=全部资产类,"1001"=库存现金,"1122"=应收账款。空字符串=不过滤。注意:取资产总计应传"1",取负债总计应传"2"'
          },
          aggregate: {
            type: 'string',
            enum: ['sum', 'count', 'list', 'top'],
            description: '聚合方式: sum=按aggregate_field求和, count=计数, list=列出明细(默认), top=取前N(需配合top_n和order_by)'
          },
          aggregate_field: {
            type: 'string',
            description: '聚合字段(aggregate=sum时必填)。常用: ending_debit(期末借方), ending_credit(期末贷方), period_debit(本期借方), period_credit(本期贷方), debit(借方发生额), credit(贷方发生额)'
          },
          top_n: {
            type: 'integer',
            description: '返回行数上限,默认50,最大200。仅aggregate=list/top时有效'
          },
          order_by: {
            type: 'string',
            description: '排序字段。仅aggregate=list/top时有效'
          },
          order_dir: {
            type: 'string',
            enum: ['desc', 'asc'],
            description: '排序方向: desc=降序, asc=升序。默认desc'
          }
        },
        required: ['source']
      }
    }
  }
];

// ── 工具执行函数 ──

export async function executeTaxTool(
  name: string,
  args: Record<string, any>
): Promise<string> {
  switch (name) {
    case 'search_tax_policy':
      return searchTaxPolicy(args.query ?? '');
    case 'calculate_tax':
      return calculateTax(args.tax_type, args.amount, args.rate);
    case 'check_voucher':
      return checkVoucher(args.voucher_no);
    case 'query_finding':
      return queryFinding(args);
    case 'get_accounting_guidance':
      return getAccountingGuidance(args.scenario);
    case 'list_exemptions':
      return listExemptions();
    case 'compare_periods':
      return comparePeriods();
    case 'generate_report_section':
      return generateReportSection(args.section_type);
    case 'web_search':
      return searchWebByQuery(args.query ?? '');
    case 'query_financial_data':
      return queryFinancialData(args);
    case 'search_file_content':
      return searchFileContent(args.keyword ?? '', args.file_filter ?? '', args.top_n ?? 20);
    case 'create_exemption':
      return createExemptionRequest(args.finding_id, args.reason, args.operator);
    default:
      return `未知工具：${name}`;
  }
}

async function searchTaxPolicy(query: string): Promise<string> {
  try {
    const ddg = await fetch(`https://lite.duckduckgo.com/lite/?q=${encodeURIComponent(query + ' site:chinatax.gov.cn OR site:gov.cn')}`);
    const html = await ddg.text();
    const snippets = html.match(/<a[^>]*class="result-snippet"[^>]*>([^<]+)<\/a>/gi)?.slice(0, 3)
      .map(s => s.replace(/<[^>]+>/g, '').trim())
      .filter(Boolean) ?? [];
    if (snippets.length) return snippets.join('\n');
    return `未找到与"${query}"直接匹配的政策结果。建议访问国家税务总局官网(www.chinatax.gov.cn)查询最新政策。`;
  } catch {
    return `无法联网搜索。建议访问以下来源查询"${query}"：\n- 国家税务总局：www.chinatax.gov.cn\n- 财政部：www.mof.gov.cn\n- 税屋：www.shui5.cn`;
  }
}

function calculateTax(taxType: string, amount: number, rate?: string): string {
  const amt = Math.abs(amount);
  let rateNum = 0.13;
  if (rate) {
    const r = parseFloat(rate.replace('%', ''));
    if (!isNaN(r)) rateNum = r / 100;
  }
  switch (taxType) {
    case 'vat': {
      const tax = amt * rateNum;
      return `增值税计算（一般计税法）：\n不含税收入 = ${amt.toFixed(2)} 元\n销项税额 = ${amt.toFixed(2)} × ${(rateNum*100).toFixed(0)}% = ${tax.toFixed(2)} 元\n\n注意：实际应缴增值税 = 销项税额 - 进项税额。小规模纳税人直接以不含税收入 × 征收率计算。`;
    }
    case 'income_tax': {
      const tax25 = amt * 0.25;
      return `企业所得税估算（25%法定税率）：\n应纳税所得额 = ${amt.toFixed(2)} 元\n应缴所得税 = ${amt.toFixed(2)} × 25% = ${tax25.toFixed(2)} 元\n\n实际税率取决于企业类型：\n- 一般企业：25%\n- 小型微利企业：≤100万部分 5%，100-300万部分 10%\n- 高新技术企业：15%\n\n此为估算，实际应以汇算清缴为准。`;
    }
    case 'surtax': {
      const cjTax = amt * 0.07;
      const jyTax = amt * 0.03;
      const dfTax = amt * 0.02;
      return `附加税估算（以实缴增值税 ${amt.toFixed(2)} 为基数，市区7%城建税）：\n城建税 = ${amt.toFixed(2)} × 7% = ${cjTax.toFixed(2)}\n教育费附加 = ${amt.toFixed(2)} × 3% = ${jyTax.toFixed(2)}\n地方教育附加 = ${amt.toFixed(2)} × 2% = ${dfTax.toFixed(2)}\n合计 = ${(cjTax + jyTax + dfTax).toFixed(2)} 元`;
    }
    default:
      return `未知税种：${taxType}。支持的类型：vat（增值税）、income_tax（企业所得税）、surtax（附加税）。`;
  }
}

function checkVoucher(voucherNo: string): string {
  if (!voucherNo) return '请提供凭证号。';
  const lines = (_taxContext.voucherLines ?? []).filter(l => l.voucher_no === voucherNo);
  if (!lines.length) return `当前数据中未找到凭证"${voucherNo}"。可能该凭证不在本次检查范围内，或凭证号拼写有误。`;
  const details = lines.map(l =>
    `  ${l.account_name}：借 ${l.debit.toFixed(2)} / 贷 ${l.credit.toFixed(2)} （${l.summary || '无摘要'}）`
  ).join('\n');
  return `凭证 ${voucherNo} 包含 ${lines.length} 行分录：\n${details}`;
}

function queryFinding(args: Record<string, any>): string {
  let results = _taxContext.reportFindings ?? [];
  if (args.rule_id) results = results.filter(f => f.rule_id === args.rule_id);
  if (args.voucher_no) results = results.filter(f => f.voucher_no === args.voucher_no);
  if (args.account_name) results = results.filter(f => f.account_name?.includes(args.account_name));
  if (!results.length) return '当前检查报告中未找到匹配的finding。';
  if (results.length > 10) return `找到 ${results.length} 条匹配finding（仅显示前5条）：\n` + results.slice(0,5).map((f, i) =>
    `${i+1}. [${f.severity}] ${f.rule_id} ${f.rule_name} —— ${f.recommendation?.slice(0,60) ?? ''}`
  ).join('\n') + `\n\n共 ${results.length} 条，建议缩小查询范围。`;
  return results.map((f, i) =>
    `${i+1}. [${f.severity}] ${f.rule_id} ${f.rule_name}\n   凭证：${f.voucher_no ?? '-'} | 科目：${f.account_name ?? '-'}\n   证据：${(f.evidence ?? []).join('；').slice(0,100)}\n   建议：${f.recommendation ?? '-'}`
  ).join('\n\n');
}

function getAccountingGuidance(scenario: string): string {
  const guidance: Record<string, string> = {
    '固定资产折旧计提': '借：管理费用/制造费用—折旧费  XXX\n贷：累计折旧  XXX\n\n金额 = 固定资产原值 × (1-残值率) / 使用年限 / 12\n残值率通常3%-5%，使用年限参考企业所得税法实施条例第六十条。',
    '月末增值税结转': '一般纳税人月末结转：\n借：应交税费—应交增值税（转出未交增值税）\n贷：应交税费—未交增值税\n\n如为多交：\n借：应交税费—未交增值税\n贷：应交税费—应交增值税（转出多交增值税）',
    '红字冲销处理': '1. 原分录红字冲回（金额用负数或红字标记）\n   借：相关科目（红字）\n   贷：相关科目（红字）\n2. 按正确金额重新入账\n   借：相关科目\n   贷：相关科目\n\n如涉及增值税红字发票，需取得《开具红字增值税专用发票信息表》。',
    '预收账款转收入': '借：预收账款/合同负债  XXX\n贷：主营业务收入  XXX\n贷：应交税费—应交增值税（销项税额）  XXX\n\n确认时点：货物发出或服务完成时。',
    '坏账准备计提': '借：信用减值损失  XXX\n贷：坏账准备  XXX\n\n计提比例参考：账龄1年内5%、1-2年20%、2-3年50%、3年以上100%（企业可根据实际情况调整）。',
    '工资社保计提': '工资：借：管理费用/销售费用/生产成本—工资  XXX\n       贷：应付职工薪酬—工资  XXX\n社保（公司部分）：借：管理费用—社保  XXX\n                 贷：应付职工薪酬—社保  XXX',
  };
  const key = Object.keys(guidance).find(k => scenario.includes(k) || k.includes(scenario));
  if (key) return guidance[key];
  return `关于"${scenario}"，建议参考《企业会计准则》相关章节及《企业所得税法实施条例》。具体分录需结合企业科目体系和业务背景确定。`;
}

// ── 新增4个工具函数 ──

function listExemptions(): string {
  const findings = _taxContext.reportFindings ?? [];
  const exempted = findings.filter(f => f.status === 'waived' || f.status === 'ignored');
  if (!exempted.length) return '当前客户没有已豁免或已忽略的finding。';
  return exempted.map((f, i) =>
    `${i + 1}. [${f.severity}] ${f.rule_id} ${f.rule_name} —— 状态：${f.status ?? '豁免'}`
  ).join('\n') + `\n\n共 ${exempted.length} 条已豁免/忽略的finding。`;
}

function comparePeriods(): string {
  const findings = _taxContext.reportFindings ?? [];
  if (!findings.length) return '当前没有检查数据可供跨期对比。';

  const byRule: Record<string, number> = {};
  for (const f of findings) {
    byRule[f.rule_id] = (byRule[f.rule_id] ?? 0) + 1;
  }
  const topRules = Object.entries(byRule).sort((a, b) => b[1] - a[1]).slice(0, 5);

  return [
    `当前期间共发现 ${findings.length} 条问题。`,
    `严重等级分布：HIGH ${findings.filter(f=>f.severity==='HIGH').length} / MEDIUM ${findings.filter(f=>f.severity==='MEDIUM').length} / LOW ${findings.filter(f=>f.severity==='LOW').length}`,
    '',
    '触发最多的规则：',
    ...topRules.map(([rule, count], i) => `  ${i+1}. ${rule}：${count} 次`),
    '',
    '注意：跨期对比需要上期数据才能做变动分析。当前工具仅展示本期概况，如需完整的跨期对比请在导入时包含历史数据。'
  ].join('\n');
}

function generateReportSection(sectionType: string): string {
  const findings = _taxContext.reportFindings ?? [];
  if (!findings.length) return '当前没有检查数据。';

  switch (sectionType) {
    case 'improvement': {
      const recs = [...new Set(findings.map(f => f.recommendation).filter(Boolean))];
      return '## 改进清单\n\n' + recs.slice(0, 10).map((r, i) => `${i+1}. ${r}`).join('\n');
    }
    case 'risk_analysis': {
      const high = findings.filter(f => f.severity === 'HIGH');
      return '## 风险分析\n\n高风险问题：' + (high.length
        ? '\n' + high.map((f, i) => `${i+1}. ${f.rule_name}（${f.voucher_no ?? '-'} | ${f.account_name ?? '-'}）`).join('\n')
        : '\n本期无高风险问题。');
    }
    case 'tax_summary': {
      const taxFindings = findings.filter(f =>
        (f.rule_id ?? '').includes('TAX') || (f.rule_name ?? '').includes('税') || (f.recommendation ?? '').includes('税')
      );
      return '## 税务合规总结\n\n' + (taxFindings.length
        ? taxFindings.map((f, i) => `${i+1}. [${f.severity}] ${f.rule_name} —— ${f.recommendation?.slice(0, 60) ?? ''}`).join('\n')
        : '本期未发现税务相关风险信号。');
    }
    case 'executive_summary':
      return '## 检查摘要\n\n' +
        `本期共检查出 ${findings.length} 条问题（HIGH ${findings.filter(f=>f.severity==='HIGH').length} / MEDIUM ${findings.filter(f=>f.severity==='MEDIUM').length} / LOW ${findings.filter(f=>f.severity==='LOW').length}）。\n` +
        '建议优先处理所有HIGH级别问题，并在月度复核会议上讨论MEDIUM级别问题的处理方案。';
    default:
      return `未知章节类型：${sectionType}。支持：improvement / risk_analysis / tax_summary / executive_summary`;
  }
}

function createExemptionRequest(findingId: string, reason: string, operator?: string): string {
  if (!findingId) return '请提供要豁免的Finding ID。';
  if (!reason) return '请提供豁免原因。';

  const findings = _taxContext.reportFindings ?? [];
  const found = findings.find(f => f.finding_id === findingId || f.rule_id === findingId);
  if (!found) return `未找到 finding "${findingId}"。请检查ID是否正确。`;

  return [
    `⚠ 豁免请求（需用户确认后执行）：`,
    `- Finding：${found.rule_id} ${found.rule_name}`,
    `- 原因：${reason}`,
    operator ? `- 操作人：${operator}` : '',
    '',
    '请在应用界面中确认此豁免。AI 不能直接修改检查结果或创建豁免——此操作为只读提示。'
  ].filter(Boolean).join('\n');
}

// ── 通用财务数据查询 ──

async function queryFinancialData(args: Record<string, any>): Promise<string> {
  if (!_dataSnapshotPath) {
    return '数据快照路径未设置，无法查询。请先完成凭证检查后再试。';
  }

  try {
    const params = {
      snapshotPath: _dataSnapshotPath,
      source: args.source || 'balance',
      search: args.search || '',
      filter_code_prefix: args.filter_code_prefix || '',
      aggregate: args.aggregate || 'list',
      aggregate_field: args.aggregate_field || '',
      top_n: args.top_n || 50,
      order_by: args.order_by || '',
      order_dir: args.order_dir || 'desc',
    };

    const result = await callDataQuery(params);
    return JSON.stringify(result, null, 2);
  } catch (err) {
    return `数据查询失败：${err instanceof Error ? err.message : String(err)}`;
  }
}

let _dataQueryFn: ((params: Record<string, any>) => Promise<Record<string, any>>) | null = null;

export function setDataQueryFn(fn: (params: Record<string, any>) => Promise<Record<string, any>>) {
  _dataQueryFn = fn;
}

async function callDataQuery(params: Record<string, any>): Promise<Record<string, any>> {
  if (!_dataQueryFn) {
    return { error: '数据查询接口未注册' };
  }
  return _dataQueryFn(params);
}

// ── 全文搜索上传文件内容 ──

async function searchFileContent(keyword: string, fileFilter: string, topN: number): Promise<string> {
  if (!_dataSnapshotPath) {
    return '尚未选择分析文件夹，无法搜索文件内容。请先在客户卡片中选择包含财务数据的月份文件夹。';
  }

  try {
    const params = {
      snapshotPath: _dataSnapshotPath,
      source: 'raw',
      search: keyword || '',
      filter_code_prefix: fileFilter || '',
      aggregate: 'list',
      aggregate_field: '',
      top_n: Math.min(topN || 20, 100),
      order_by: '',
      order_dir: 'desc',
    };

    const result = await callDataQuery(params);

    if (result.error) {
      return `搜索失败：${result.error}`;
    }

    const rows = result.rows || [];
    const total = result.total_matches || result.total || 0;

    if (!rows.length) {
      if (!keyword) {
        // 无关键词→返回文件清单
        return '未找到上传文件。请先选择包含Excel/CSV文件的月份文件夹。';
      }
      return `在已上传的文件中未找到与"${keyword}"匹配的内容。请检查关键词拼写，或尝试更宽泛的搜索词。`;
    }

    // 格式化输出：按文件分组
    const byFile: Record<string, Array<{ sheet: string; row: number; data: Record<string, string> }>> = {};
    for (const row of rows) {
      const file = row.file || '未知文件';
      if (!byFile[file]) byFile[file] = [];
      byFile[file].push({
        sheet: row.sheet || '',
        row: row.row_index || 0,
        data: row.data || {},
      });
    }

    const lines: string[] = [];
    lines.push(`搜索"${keyword || '(全部文件)'}" — 共 ${total} 条匹配（显示前 ${rows.length} 条）：`);
    lines.push('');

    for (const [file, matches] of Object.entries(byFile)) {
      lines.push(`### 📄 ${file}（${matches.length} 条）`);
      for (const m of matches.slice(0, 10)) {
        const cols = Object.entries(m.data)
          .filter(([, v]) => v !== '' && v !== '0' && v !== '0.00')
          .map(([k, v]) => `${k}=${v}`)
          .join(', ');
        lines.push(`- [${m.sheet}] 第${m.row}行：${cols || '(空行)'}`);
      }
      if (matches.length > 10) {
        lines.push(`  ...还有 ${matches.length - 10} 条匹配未显示`);
      }
      lines.push('');
    }

    return lines.join('\n');
  } catch (err) {
    return `文件搜索失败：${err instanceof Error ? err.message : String(err)}`;
  }
}
