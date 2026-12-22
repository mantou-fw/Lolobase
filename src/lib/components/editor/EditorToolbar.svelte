<script lang="ts">
	import {
		Bold,
		CheckSquare,
		Code,
		GitBranch,
		Heading2,
		Italic,
		Kanban,
		Link2,
		List,
		PenTool,
		Quote,
		Sigma,
		Shapes,
		Table,
		Workflow
	} from '@lucide/svelte';
	import { Button } from '#lib/components/ui/button/index.js';

	export interface FormatInsertion {
		prefix: string;
		suffix?: string;
		placeholder?: string;
	}

	interface Props {
		onInsert: (insertion: FormatInsertion) => void;
	}

	let { onInsert }: Props = $props();

	const actions: Array<{
		label: string;
		icon: typeof Bold;
		insertion: FormatInsertion;
	}> = [
		{ label: 'Heading', icon: Heading2, insertion: { prefix: '## ', placeholder: 'Section Title' } },
		{ label: 'Bold', icon: Bold, insertion: { prefix: '**', suffix: '**', placeholder: 'bold text' } },
		{ label: 'Italic', icon: Italic, insertion: { prefix: '*', suffix: '*', placeholder: 'italic text' } },
		{ label: 'Code', icon: Code, insertion: { prefix: '```ts\n', suffix: '\n```', placeholder: '// code' } },
		{ label: 'WikiLink', icon: Workflow, insertion: { prefix: '[[', suffix: ']]', placeholder: 'guides/getting-started' } },
		{ label: 'Link', icon: Link2, insertion: { prefix: '[', suffix: '](https://example.com)', placeholder: 'link text' } },
		{ label: 'List', icon: List, insertion: { prefix: '- ', placeholder: 'List item' } },
		{ label: 'Checklist', icon: CheckSquare, insertion: { prefix: '- [ ] ', placeholder: 'Task item' } },
		{ label: 'Quote', icon: Quote, insertion: { prefix: '> ', placeholder: 'Note or callout' } },
		{
			label: 'Table',
			icon: Table,
			insertion: {
				prefix: '\n| Column A | Column B |\n| --- | --- |\n| ',
				suffix: ' | Value |\n',
				placeholder: 'Key'
			}
		},
		{
			label: 'Mermaid',
			icon: GitBranch,
			insertion: {
				prefix: '\n```mermaid\nflowchart LR\n  ',
				suffix: '\n```\n',
				placeholder: 'A[Client] --> B[SvelteKit] --> C[(PostgreSQL)]'
			}
		},
		{
			label: 'KaTeX',
			icon: Sigma,
			insertion: {
				prefix: '\n$$\n',
				suffix: '\n$$\n',
				placeholder: 'E = mc^2 + \\sum_{i=1}^{n} x_i'
			}
		},
		{
			label: 'PlantUML',
			icon: Shapes,
			insertion: {
				prefix: '\n```plantuml\n@startuml\n',
				suffix: '\n@enduml\n```\n',
				placeholder: 'Alice -> Bob: Hello Wiki KB'
			}
		},
		{
			label: 'Excalidraw',
			icon: PenTool,
			insertion: {
				prefix: '\n```excalidraw\n',
				suffix: '\n```\n',
				placeholder: '11111111-1111-4111-8111-111111111111'
			}
		},
		{
			label: 'Kanban',
			icon: Kanban,
			insertion: {
				prefix: '\n```kanban\n',
				suffix: '\n```\n',
				placeholder: '22222222-2222-4222-8222-222222222222'
			}
		}
	];
</script>

<div class="flex flex-wrap items-center gap-1 rounded-t-lg border border-b-0 border-border bg-muted/40 p-1.5">
	{#each actions as action (action.label)}
		{@const Icon = action.icon}
		<Button
			type="button"
			variant="ghost"
			size="sm"
			class="h-7 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
			title={action.label}
			onclick={() => onInsert(action.insertion)}
		>
			<Icon class="size-3.5 shrink-0" />
			<span class="hidden sm:inline">{action.label}</span>
		</Button>
	{/each}
</div>
