import '@testing-library/jest-dom';

// Mock localStorage
const localStorageMock = (() => {
  let store = {};
  return {
    getItem: (key) => store[key] ?? null,
    setItem: (key, value) => { store[key] = String(value); },
    removeItem: (key) => { delete store[key]; },
    clear: () => { store = {}; },
  };
})();

Object.defineProperty(window, 'localStorage', { value: localStorageMock });

// Mock import.meta.env
if (!import.meta.env.VITE_API_BASE) {
  import.meta.env.VITE_API_BASE = 'http://localhost:8080';
}
if (!import.meta.env.VITE_WS_BASE) {
  import.meta.env.VITE_WS_BASE = 'ws://localhost:8080/ws';
}

// jsdom's Blob/File lack arrayBuffer() and text(); browsers provide them.
for (const method of ['arrayBuffer', 'text']) {
  if (typeof Blob.prototype[method] !== 'function') {
    Blob.prototype[method] = function read() {
      return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(reader.error);
        if (method === 'text') reader.readAsText(this);
        else reader.readAsArrayBuffer(this);
      });
    };
  }
}
