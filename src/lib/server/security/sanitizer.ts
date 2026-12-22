import sanitizeHtml from 'sanitize-html';

const ALLOWED_TAGS = [
	'h1',
	'h2',
	'h3',
	'h4',
	'h5',
	'h6',
	'p',
	'br',
	'hr',
	'blockquote',
	'pre',
	'code',
	'ul',
	'ol',
	'li',
	'strong',
	'em',
	'del',
	's',
	'a',
	'img',
	'table',
	'thead',
	'tbody',
	'tr',
	'th',
	'td',
	'span',
	'div',
	'input',
	'details',
	'summary',
	'sup',
	'sub',
	'kbd',
	'mark',
	'svg',
	'path',
	'line',
	'rect',
	'circle',
	'g'
];

const ALLOWED_ATTRIBUTES: sanitizeHtml.IOptions['allowedAttributes'] = {
	a: ['href', 'title', 'target', 'rel', 'class'],
	img: ['src', 'alt', 'title', 'width', 'height', 'loading', 'class'],
	code: ['class'],
	pre: ['class'],
	span: ['class', 'aria-hidden', 'style'],
	div: [
		'class',
		'data-diagram-type',
		'data-diagram-source',
		'data-diagram-url',
		'data-drawing-id',
		'data-excalidraw-source',
		'data-embed-type',
		'data-kanban-board-id',
		'data-note-id'
	],
	table: ['class'],
	details: ['class', 'open'],
	summary: ['class'],
	h1: ['id'],
	h2: ['id'],
	h3: ['id'],
	h4: ['id'],
	h5: ['id'],
	h6: ['id'],
	th: ['align'],
	td: ['align'],
	input: ['type', 'checked', 'disabled'],
	svg: ['xmlns', 'width', 'height', 'viewBox', 'preserveAspectRatio', 'class'],
	path: ['d', 'fill', 'stroke', 'stroke-width'],
	line: ['x1', 'y1', 'x2', 'y2', 'stroke', 'stroke-width'],
	rect: ['x', 'y', 'width', 'height', 'fill', 'stroke'],
	circle: ['cx', 'cy', 'r', 'fill', 'stroke'],
	g: ['fill', 'stroke', 'transform']
};

export interface SanitizeRenderedHtmlOptions {
	publicDocs?: boolean;
}

export function sanitizeRenderedHtml(
	dirtyHtml: string,
	options: SanitizeRenderedHtmlOptions = {}
): string {
	return sanitizeHtml(dirtyHtml, {
		parser: {
			lowerCaseAttributeNames: false
		},
		allowedTags: ALLOWED_TAGS,
		allowedAttributes: ALLOWED_ATTRIBUTES,
		allowedSchemes: ['http', 'https', 'mailto'],
		allowedSchemesAppliedToAttributes: ['href', 'src'],
		allowProtocolRelative: false,
		allowedStyles: {
			span: {
				height: [/^[0-9.]+(em|ex|px|%)$/],
				width: [/^[0-9.]+(em|ex|px|%)$/],
				top: [/^-?[0-9.]+(em|ex|px|%)$/],
				left: [/^-?[0-9.]+(em|ex|px|%)$/],
				'margin-left': [/^-?[0-9.]+(em|ex|px|%)$/],
				'margin-right': [/^-?[0-9.]+(em|ex|px|%)$/],
				'padding-left': [/^[0-9.]+(em|ex|px|%)$/],
				'padding-right': [/^[0-9.]+(em|ex|px|%)$/],
				'border-bottom-width': [/^[0-9.]+(em|ex|px)$/],
				'vertical-align': [/^-?[0-9.]+(em|ex|px|%)$|^(baseline|middle|top|bottom)$/]
			}
		},
		transformTags: {
			a: (tagName, attribs) => {
				const href = (attribs.href ?? '').trim();
				if (options.publicDocs && /^\/(?:_|%5F)/i.test(href)) {
					return { tagName: 'span', attribs: {} };
				}
				const isExternal = /^https?:\/\//i.test(href);
				if (!isExternal) return { tagName, attribs };
				return {
					tagName,
					attribs: {
						...attribs,
						target: '_blank',
						rel: 'noopener noreferrer'
					}
				};
			},
			input: (tagName, attribs) => {
				if (attribs.type !== 'checkbox') {
					return { tagName: 'span', attribs: {} };
				}
				return {
					tagName,
					attribs: {
						type: 'checkbox',
						disabled: 'disabled',
						...(attribs.checked !== undefined ? { checked: 'checked' } : {})
					}
				};
			}
		}
	});
}
