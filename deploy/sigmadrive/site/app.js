const showError = (message) => {
  document.getElementById('hero-title').textContent = '콘텐츠를 표시할 수 없습니다.';
  document.getElementById('hero-subtitle').textContent = '잠시 후 다시 시도해 주세요.';
  const error = document.getElementById('content-error');
  error.textContent = message;
  error.hidden = false;
};

const readItems = async (collection, query) => {
  const response = await fetch(`/api/${collection}?${query}`, { cache: 'no-store' });
  if (!response.ok) throw new Error(`${collection}: HTTP ${response.status}`);
  const result = await response.json();
  if (!Array.isArray(result.data)) throw new Error(`${collection}: invalid data`);
  return result.data;
};

const renderFeature = (feature, index) => {
  const card = document.createElement('article');
  card.className = 'feature-card';
  const number = document.createElement('span');
  number.className = 'feature-index';
  number.textContent = `FEATURE ${String(index + 1).padStart(2, '0')}`;
  const title = document.createElement('h3');
  title.textContent = feature.title;
  const description = document.createElement('p');
  description.textContent = feature.description;
  card.append(number, title, description);
  return card;
};

const loadContent = async () => {
  try {
    const [pages, features] = await Promise.all([
      readItems('pages', new URLSearchParams({ slug: 'home' })),
      readItems('features', ''),
    ]);
    const page = pages[0];
    if (!page) throw new Error('Published home page not found');
    document.getElementById('hero-title').textContent = page.title;
    document.getElementById('hero-subtitle').textContent = page.subtitle;
    document.getElementById('page-body').textContent = page.body;
    document.getElementById('feature-list').replaceChildren(...features.map(renderFeature));
  } catch (error) {
    showError(`Directus 콘텐츠 조회에 실패했습니다. ${error.message}`);
  }
};

loadContent();
