<script lang="ts">
	import { Upload } from '@lucide/svelte';
	import { toast } from 'svelte-sonner';
	import { Button } from '#lib/components/ui/button/index.js';
	import { fetchAssets } from '#lib/remote/assets.remote.js';

	let isUploading = $state(false);
	let isDragging = $state(false);
	let fileInput = $state<HTMLInputElement | null>(null);

	async function uploadSingleFile(file: File) {
		const formData = new FormData();
		formData.append('file', file);

		const response = await fetch('/_api/assets', {
			method: 'POST',
			body: formData
		});

		if (!response.ok) {
			const errData = await response.json().catch(() => null);
			throw new Error(errData?.message || `Failed to upload ${file.name}`);
		}
	}

	async function handleFiles(fileList: FileList | null) {
		if (!fileList || fileList.length === 0) return;
		isUploading = true;
		let uploadedCount = 0;

		try {
			for (const file of Array.from(fileList)) {
				await uploadSingleFile(file);
				uploadedCount += 1;
			}
			await fetchAssets().refresh();
			toast.success(
				uploadedCount === 1 ? 'Uploaded 1 file' : `Uploaded ${uploadedCount} files`
			);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : 'Upload failed');
		} finally {
			isUploading = false;
			if (fileInput) fileInput.value = '';
		}
	}

	function handleDrop(event: DragEvent) {
		event.preventDefault();
		isDragging = false;
		handleFiles(event.dataTransfer?.files ?? null);
	}
</script>

<div
	role="region"
	aria-label="Asset upload dropzone"
	ondragover={(e) => {
		e.preventDefault();
		isDragging = true;
	}}
	ondragleave={() => (isDragging = false)}
	ondrop={handleDrop}
	class="flex flex-col items-center justify-center rounded-xl border-2 border-dashed p-8 text-center transition-colors {isDragging
		? 'border-primary bg-primary/5'
		: 'border-border bg-muted/20'}"
>
	<Upload class="mb-3 size-7 text-muted-foreground" />
	<p class="text-sm font-medium">Drag and drop images or documents here</p>
	<p class="mt-1 text-xs text-muted-foreground">
		Stored locally in your data folder · Max 15 MB per file (images, PDF, Markdown, JSON, text)
	</p>

	<input
		bind:this={fileInput}
		type="file"
		multiple
		class="hidden"
		onchange={(e) => handleFiles(e.currentTarget.files)}
	/>

	<Button
		type="button"
		variant="outline"
		size="sm"
		disabled={isUploading}
		class="mt-4"
		onclick={() => fileInput?.click()}
	>
		{isUploading ? 'Uploading...' : 'Choose Files'}
	</Button>
</div>
