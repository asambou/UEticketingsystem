import '@fontsource-variable/archivo/standard.css';
import './styles.css';
import { startApp } from './app';
import { demoBackend } from './backend/demo';

const backend = demoBackend();
startApp(document.getElementById('app')!, backend, { demo: backend, authType: null, authError: null });
