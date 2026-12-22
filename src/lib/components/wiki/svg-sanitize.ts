import {
	SAFE_SVG_ATTRIBUTES,
	SAFE_SVG_TAGS,
	isSafeSvgId,
	isUnsafeSvgAttributeValue,
	sanitizeInlineSvgStyle,
	sanitizeSvgStyleSheet
} from '../../domain/svg/svg-sanitize-policy.js';

function generateSvgScopeId(): string {
	const random = Math.random().toString(36).slice(2, 10);
	return `svg-${Date.now().toString(36)}-${random}`;
}

function unwrapElement(element: Element): void {
	const parent = element.parentNode;
	if (!parent) {
		element.remove();
		return;
	}
	while (element.firstChild) {
		parent.insertBefore(element.firstChild, element);
	}
	element.remove();
}

/**
 * Strict SVG DOM allowlist hardening used before importing Mermaid/Excalidraw
 * markup into the live document. Removes dangerous elements, unwraps safe
 * clickable labels, sanitizes inline/stylesheet CSS, and blocks script URLs
 * including XML-entity-decoded/whitespace obfuscated forms.
 */
export function hardenSvgElement(root: Element): void {
	const originalRootId = root.getAttribute('id')?.trim() ?? '';
	const originalScopeId = originalRootId && isSafeSvgId(originalRootId) ? originalRootId : '';
	const scopeId = generateSvgScopeId();
	root.setAttribute('id', scopeId);
	const elements = [root, ...root.querySelectorAll('*')];
	for (const element of elements) {
		const tag = element.nodeName.toLowerCase();
		if (tag === 'a') {
			// Mermaid click links wrap labels in <a>; keep the labels, drop the link.
			unwrapElement(element);
			continue;
		}
		if (!SAFE_SVG_TAGS.has(tag)) {
			element.remove();
			continue;
		}
		if (tag === 'style') {
			const sanitizedCss = sanitizeSvgStyleSheet(element.textContent ?? '', {
				scopeId,
				originalScopeId
			});
			if (!sanitizedCss) {
				element.remove();
				continue;
			}
			element.textContent = sanitizedCss;
		}
		for (const attribute of [...element.attributes]) {
			const name = attribute.name.toLowerCase();
			if (name === 'style') {
				const sanitizedStyle = sanitizeInlineSvgStyle(attribute.value ?? '');
				if (sanitizedStyle) {
					element.setAttribute(attribute.name, sanitizedStyle);
				} else {
					element.removeAttribute(attribute.name);
				}
				continue;
			}
			if (
				!SAFE_SVG_ATTRIBUTES.has(name) ||
				name.startsWith('on') ||
				name === 'href' ||
				name === 'xlink:href' ||
				name === 'src'
			) {
				element.removeAttribute(attribute.name);
				continue;
			}
			if (isUnsafeSvgAttributeValue(name, attribute.value ?? '')) {
				element.removeAttribute(attribute.name);
			}
		}
	}
}
