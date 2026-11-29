<script setup lang="ts">
import PopupSettings from "@/components/popup/PopupSettings.vue"
</script>
<template>
	<div class="sb-prefs-page">
		<h1>Viewing preferences</h1>
		<div class="sb sb-preferences-full">
			<PopupSettings
				:service="null"
				expanded
			/>
		</div>
	</div>
</template>
<style>
@import "@/components/popup/popup.css";
/* the service picker sits on the heading's line */
.sb-prefs-page {
	position: relative;
	max-width: 620px;
}
.sb-prefs-page h1 {
	margin-bottom: var(--sb-space-xl);
	padding-right: 160px;
}
.sb-prefs-page .sb-scope {
	position: absolute;
	top: 0;
	right: 0;
}
</style>
