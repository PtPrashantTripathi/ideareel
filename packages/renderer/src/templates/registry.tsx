import type { ComponentType } from 'react';
import { BigNumberTemplate } from './BigNumber.tsx';
import { BulletsTemplate } from './Bullets.tsx';
import { CalloutTemplate } from './Callout.tsx';
import { DialogueTwoTemplate } from './DialogueTwo.tsx';
import { HostTemplate } from './Host.tsx';
import { OutroTemplate } from './Outro.tsx';
import { QuoteTemplate } from './Quote.tsx';
import { ReactionTemplate } from './Reaction.tsx';
import { ChatTemplate, InboxTemplate, RosterTemplate } from './Screens.tsx';
import { TitleTemplate } from './Title.tsx';
import type { TemplateProps } from './common.tsx';

// Template id -> component. The catalog's template manifests (slots, limits, targets) are the data side; these are the drawing side.
// verify: tools/ checks every catalog template has an entry here and vice versa.
export const TEMPLATE_COMPONENTS: Record<string, ComponentType<TemplateProps>> = {
  'tpl.title': TitleTemplate,
  'tpl.bullets': BulletsTemplate,
  'tpl.outro': OutroTemplate,
  'tpl.big_number': BigNumberTemplate,
  'tpl.quote': QuoteTemplate,
  'tpl.callout': CalloutTemplate,
  'tpl.host': HostTemplate,
  'tpl.dialogue_two': DialogueTwoTemplate,
  'tpl.reaction': ReactionTemplate,
  'tpl.chat': ChatTemplate,
  'tpl.inbox': InboxTemplate,
  'tpl.roster': RosterTemplate,
};

export function templateFor(id: string): ComponentType<TemplateProps> {
  const component = TEMPLATE_COMPONENTS[id];
  if (!component) throw new Error(`no renderer for template "${id}" (known: ${Object.keys(TEMPLATE_COMPONENTS).join(', ')})`);
  return component;
}
