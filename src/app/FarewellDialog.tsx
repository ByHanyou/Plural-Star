import React, {useState} from 'react';
import {View, TouchableOpacity, ScrollView, Modal, Linking} from 'react-native';
import {useTranslation} from 'react-i18next';
import {Text} from '../components/AppText';
import {CheckBox} from '../components/controls';
import {fontScale} from '../theme';
import {useTheme} from '../themeContext';
import {DISCORD_URL} from '../utils';
import {logError} from '../utils/log';

export const FarewellDialog = ({visible, onClose}: {visible: boolean; onClose: (hide: boolean) => void}) => {
  const T = useTheme();
  const {t} = useTranslation();
  const fs = fontScale(T);
  const [hide, setHide] = useState(false);
  const done = () => onClose(hide);
  const join = () => {
    onClose(hide);
    Linking.openURL(DISCORD_URL).catch(e => logError('farewell', e));
  };
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={done}>
      <View style={{flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', justifyContent: 'center', padding: 24}}>
        <View accessibilityViewIsModal onAccessibilityEscape={done} style={{backgroundColor: T.card, borderRadius: 14, borderWidth: 1, borderColor: T.border, overflow: 'hidden'}}>
          <ScrollView style={{maxHeight: 260}} contentContainerStyle={{padding: 16}}>
            <Text style={{fontSize: fs(13), color: T.dim, lineHeight: fs(19)}}>{t('hub.farewellMessage')}</Text>
          </ScrollView>
          <TouchableOpacity onPress={() => setHide(h => !h)} activeOpacity={0.7}
            accessibilityRole="checkbox" accessibilityState={{checked: hide}} accessibilityLabel={t('hub.dontShowAgain')}
            style={{flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, paddingVertical: 11, borderTopWidth: 1, borderTopColor: T.border}}>
            <CheckBox on={hide} />
            <Text style={{flex: 1, fontSize: fs(14), color: T.text}} numberOfLines={1}>{t('hub.dontShowAgain')}</Text>
          </TouchableOpacity>
          <View style={{flexDirection: 'row', borderTopWidth: 1, borderTopColor: T.border}}>
            <TouchableOpacity onPress={done} activeOpacity={0.7} accessibilityRole="button" accessibilityLabel={t('common.ok')}
              style={{flex: 1, alignItems: 'center', paddingVertical: 13, borderRightWidth: 1, borderRightColor: T.border}}>
              <Text style={{fontSize: fs(13), color: T.dim}}>{t('common.ok')}</Text>
            </TouchableOpacity>
            <TouchableOpacity onPress={join} activeOpacity={0.7} accessibilityRole="button" accessibilityLabel={t('hub.joinDiscord')}
              style={{flex: 1, alignItems: 'center', paddingVertical: 13}}>
              <Text style={{fontSize: fs(13), fontWeight: '600', color: T.accent}}>{t('hub.joinDiscord')}</Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>
  );
};
