import type { ApprovedTemplate } from '@repo/contracts';
import { Banner, Box, Card, Text } from '@repo/ui';

import { templateChooserStrings as strings } from './strings';
import { unsupportedMessage } from './utils';

// Show one labelled block of template text, or nothing when the template has none.
function PreviewBlock({ label, text }: { label: string; text: string | null }) {
  if (!text) return null;
  return (
    <Box className="gap-1">
      <Text className="text-muted-foreground" variant="caption">
        {label}
      </Text>
      <Text variant="body">{text}</Text>
    </Box>
  );
}

// Read-only preview of one approved template exactly as stored, with its variables left unfilled.
export function TemplatePreview({ template }: { template: ApprovedTemplate }) {
  const unsupported = unsupportedMessage(template);
  return (
    <Box className="gap-3">
      <Box className="gap-1">
        <Text accessibilityRole="header" variant="title">
          {template.name}
        </Text>
        <Text className="text-muted-foreground" variant="bodyCompact">
          {[template.language, template.category, strings.variables(template.parameterCount)]
            .filter(Boolean)
            .join(' · ')}
        </Text>
      </Box>
      {unsupported ? <Banner tone="info">{unsupported}</Banner> : null}
      <Card className="gap-3 p-4">
        <PreviewBlock label={strings.previewHeader} text={template.headerText} />
        <PreviewBlock label={strings.previewBody} text={template.bodyText} />
        <PreviewBlock label={strings.previewFooter} text={template.footerText} />
        {template.bodyText === null && template.headerText === null ? (
          <Text className="text-muted-foreground" variant="body">
            {strings.noPreviewText}
          </Text>
        ) : null}
        {template.buttons.length > 0 ? (
          <Box className="gap-1">
            <Text className="text-muted-foreground" variant="caption">
              {strings.previewButtons}
            </Text>
            {template.buttons.map((button, index) => (
              <Text key={`${index}-${button.text}`} variant="body">
                {button.text}
              </Text>
            ))}
          </Box>
        ) : null}
      </Card>
      <Text className="text-muted-foreground" variant="caption">
        {strings.previewNote}
      </Text>
    </Box>
  );
}
