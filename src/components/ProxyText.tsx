import React from 'react';
import {View} from 'react-native';
import {Text} from './AppText';
import {emojiClusters} from '../utils';

export const ProxyText = ({value, size, color, label}: {value: string; size: number; color: string; label?: string}) => (
  <View accessible={!!label} accessibilityLabel={label} accessibilityElementsHidden={!label} importantForAccessibility={label ? 'yes' : 'no-hide-descendants'}
    style={{flexDirection: 'row', alignItems: 'center'}}>
    {emojiClusters(value).map((cluster, i) => (
      <Text key={i} style={{fontSize: size, color}} accessibilityElementsHidden importantForAccessibility="no">{cluster === ' ' ? ' ' : cluster}</Text>
    ))}
  </View>
);
