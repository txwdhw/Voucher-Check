import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { installMockApi } from './mock-api';
import './styles.css';

installMockApi();

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
