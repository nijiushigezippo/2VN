import logo from '../../resources/brand/2vn.png?inline';

export const appIcon = Buffer.from(logo.slice(logo.indexOf(',') + 1), 'base64');
