import { UIIcon } from '@gluestack-ui/core/icon/creator';
import { createSelect } from '@gluestack-ui/core/select/creator';
import { FlatList, ScrollView, SectionList, TextInput, VirtualizedList } from 'react-native';

import { Box } from '../box';
import { Pressable } from '../pressable';
import { Text } from '../text';

// Map the gluestack select to the inline primitives so searchable forms can keep the list in page flow.
export const Select = createSelect(
  { Root: Box, Trigger: Pressable, Input: TextInput, Icon: UIIcon },
  {
    Portal: Box,
    Backdrop: Pressable,
    Content: Box,
    DragIndicator: Box,
    DragIndicatorWrapper: Box,
    Item: Pressable,
    ItemText: Text,
    ScrollView,
    VirtualizedList,
    FlatList,
    SectionList,
    SectionHeaderText: Text,
  }
);
