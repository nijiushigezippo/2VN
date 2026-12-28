import React from 'react';
import ReactDOM from 'react-dom/client';
import { HashRouter } from 'react-router-dom';
import { MotionConfig } from 'motion/react';
import App from './App';
import './styles/global.css';
import './styles/visual-workflow.css';
import './styles/workbench.css';
import './styles/inkscape.css';
import './styles/widescreen.css';
import './styles/dynamic-shelf.css';
import './styles/glass-workspace.css';
import './styles/story-menu.css';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <HashRouter>
      <MotionConfig reducedMotion="user"><App /></MotionConfig>
    </HashRouter>
  </React.StrictMode>
);
