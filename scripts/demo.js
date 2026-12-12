'use strict';

process.env.DEMO_MODE = '1';
if (!process.env.DISPLAY_SOURCE) process.env.DISPLAY_SOURCE = 'test';
if (!process.env.PORT) process.env.PORT = '3000';

require('../server');
